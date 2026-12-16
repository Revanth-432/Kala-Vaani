import { createHash, randomUUID } from 'crypto';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { RazorpayService } from './razorpay.service';
import { OrderStatus, MediaType, InquiryStatus, Prisma } from '@artisan/database';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayService,
  ) {}

  private timer?: NodeJS.Timeout;
  private sweeping = false;

  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.sweeping) return;
      this.sweeping = true;
      this.expireReservations()
        .catch(err => this.logger.error(err.message))
        .finally(() => { this.sweeping = false; });
    }, 60000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async createOrder(buyerId: string, dto: CreateOrderDto) {
    // The first order's primary key prevents concurrent retries from debiting twice.
    const checkoutId = dto.requestId
      ? createHash('sha256').update(JSON.stringify([buyerId, dto])).digest('hex').slice(0, 32)
          .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5')
      : randomUUID();
    if (dto.requestId) {
      const existing = await this.prisma.order.findMany({ where: { buyerId, checkoutId }, include: this.orderInclude });
      if (existing.length) {
        const first = existing[0]!;
        if (existing.some(o => o.status === 'CANCELLED')) throw new BadRequestException('Checkout cancelled.');
        const summary = this.checkoutResponse(existing);
        return {
          ...summary,
          payment: first.razorpayOrderId && !first.razorpayPaymentId
            ? this.checkoutDetails(summary, first.razorpayOrderId) : null,
        };
      }
    }
    const bulk = dto.inquiryId ? await this.getPayableInquiry(dto.inquiryId, buyerId) : null;
    const items = bulk
      ? [{ productId: bulk.productId, quantity: bulk.requestedQuantity, expectedPrice: undefined }]
      : dto.items;
    const ids = items.map(i => i.productId);
    if (!ids.length || new Set(ids).size !== ids.length) {
      throw new BadRequestException('Provide one line per product.');
    }
    const products = await this.prisma.product.findMany({
      where: { id: { in: ids }, status: 'PUBLISHED' },
      include: { pricing: true },
    });
    const groups = new Map<string, Prisma.OrderItemCreateManyOrderInput[]>();
    let paise = 0;
    for (const item of items) {
      const p = products.find(p => p.id === item.productId);
      if (!p) throw new BadRequestException('Product unavailable. Refresh your cart.');
      const price = Number(bulk ? bulk.agreedPrice : p.pricing?.aiRecommendedPrice);
      if (!(price > 0) || (!bulk && p.pricing?.currency !== 'INR') ||
          (item.expectedPrice !== undefined && item.expectedPrice !== price)) {
        throw new BadRequestException('Price changed or unavailable. Review the item before ordering.');
      }
      if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
          (!bulk && item.quantity > Math.min(p.availableStock, p.baseStock))) {
        throw new BadRequestException('Quantity exceeds stock or the per-order limit.');
      }
      const lines = groups.get(p.artisanId) ?? [];
      lines.push({ productId: p.id, quantity: item.quantity, priceAtPurchase: price });
      groups.set(p.artisanId, lines);
      paise += Math.round(price * 100) * item.quantity;
    }
    if (!Number.isSafeInteger(paise) || paise > 9999999999) {
      throw new BadRequestException('Order total exceeds the supported amount.');
    }
    const online = dto.paymentMethod === 'ONLINE';
    if (online && !this.razorpay.isConfigured()) {
      throw new ServiceUnavailableException('Online payment unavailable.');
    }
    const gateway = online
      ? await this.razorpay.createOrder(paise / 100, checkoutId, { buyerId, checkoutId })
      : null;
    const reservedUntil = online ? new Date(Date.now() + 30 * 60000) : null;

    const orders = await this.prisma.$transaction(async tx => {
      // Lock products in a fixed order. A failed conditional update rolls back the entire cart.
      for (const item of [...items].sort((a, b) => a.productId.localeCompare(b.productId))) {
        const p = products.find(p => p.id === item.productId)!;
        const result = await tx.product.updateMany({
          where: {
            id: p.id, status: 'PUBLISHED', artisanId: p.artisanId,
            ...(!bulk && {
              availableStock: { gte: item.quantity }, baseStock: { gte: item.quantity },
              pricing: { is: { aiRecommendedPrice: p.pricing!.aiRecommendedPrice, currency: 'INR' } },
            }),
          },
          // Accepted wholesale quotes are made to order, independent of retail stock.
          data: bulk ? { updatedAt: new Date() } : { availableStock: { decrement: item.quantity } },
        });
        if (!result.count) throw new BadRequestException('Stock or price changed. Refresh your cart.');
      }
      const created = [];
      for (const [artisanId, lines] of groups) {
        const subtotal = lines.reduce((sum, l) => sum + Math.round(Number(l.priceAtPurchase) * 100) * l.quantity!, 0);
        const order = await tx.order.create({
          data: {
            id: created.length ? randomUUID() : checkoutId,
            buyerId, artisanId, checkoutId, reservedUntil, stockDebited: !bulk,
            totalAmount: subtotal / 100, currency: 'INR',
            shippingAddress: dto.shippingAddress.trim(), buyerPhone: dto.buyerPhone.trim(),
            buyerNotes: dto.buyerNotes, razorpayOrderId: gateway?.id,
            items: { create: lines },
          },
          include: this.orderInclude,
        });
        created.push(order);
        if (bulk) {
          const claim = await tx.b2BInquiry.updateMany({
            where: { id: bulk.id, status: 'ACCEPTED', agreedPrice: bulk.agreedPrice },
            data: { status: 'ORDERED', orderId: order.id },
          });
          if (!claim.count) throw new BadRequestException('This quote has already been ordered.');
        }
      }
      return created;
    });
    await this.prisma.profile.updateMany({
      where: { userId: buyerId }, data: { address: dto.shippingAddress.trim() },
    }).catch(err => this.logger.warn(err.message));
    const result = this.checkoutResponse(orders);
    return { ...result, payment: gateway ? this.checkoutDetails(result, gateway.id) : null };
  }

  private checkoutResponse(orders: Prisma.OrderGetPayload<{ include: OrdersService['orderInclude'] }>[]) {
    const summaries = orders.map(o => this.formatOrderResponse(o));
    return {
      ...summaries[0]!,
      orderIds: orders.map(o => o.id),
      totalAmount: orders.reduce((n, o) => n + Math.round(Number(o.totalAmount) * 100), 0) / 100,
      items: summaries.flatMap(o => o.items),
      reservedUntil: orders[0]!.reservedUntil,
      serverTime: new Date(),
    };
  }

  private async getPayableInquiry(id: string, buyerId: string) {
    const inquiry = await this.prisma.b2BInquiry.findUnique({ where: { id } });
    if (!inquiry || inquiry.b2bBuyerId !== buyerId || inquiry.status !== InquiryStatus.ACCEPTED ||
        !inquiry.agreedPrice) {
      throw new BadRequestException('Quote unavailable or already ordered.');
    }
    return inquiry;
  }

  async verifyPayment(orderId: string, buyerId: string, dto: VerifyPaymentDto) {
    if (!this.razorpay.verifySignature(dto.razorpayOrderId, dto.razorpayPaymentId, dto.razorpaySignature)) {
      throw new BadRequestException('Payment could not be verified.');
    }
    return this.finishCheckout(orderId, buyerId, dto);
  }

  async switchToCashOnDelivery(orderId: string, buyerId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, buyerId } });
    if (!order?.razorpayOrderId || order.razorpayPaymentId || !(await this.razorpay.canRelease(order.razorpayOrderId))) {
      throw new BadRequestException('Payment may be in progress. Check status before switching.');
    }
    return this.finishCheckout(orderId, buyerId);
  }

  private async finishCheckout(orderId: string, buyerId: string, dto?: VerifyPaymentDto) {
    return this.prisma.$transaction(async tx => {
      const order = await tx.order.findFirst({ where: { id: orderId, buyerId } });
      if (!order || !order.razorpayOrderId ||
          (dto && order.razorpayOrderId !== dto.razorpayOrderId)) {
        throw new BadRequestException('Checkout unavailable.');
      }
      const group = order.checkoutId ? { buyerId, checkoutId: order.checkoutId } : { buyerId, id: orderId };
      if (!order.razorpayPaymentId) {
        const count = await tx.order.count({ where: group });
        const updated = await tx.order.updateMany({
          where: { ...group, status: 'PENDING', razorpayOrderId: order.razorpayOrderId, razorpayPaymentId: null },
          data: dto
            ? { razorpayPaymentId: dto.razorpayPaymentId, razorpaySignature: dto.razorpaySignature, reservedUntil: null }
            : { razorpayOrderId: null, reservedUntil: null },
        });
        if (updated.count !== count) throw new BadRequestException('Checkout expired or changed.');
      } else if (dto?.razorpayPaymentId !== order.razorpayPaymentId) {
        throw new BadRequestException('Already paid.');
      }
      return this.checkoutResponse(await tx.order.findMany({ where: group, include: this.orderInclude }));
    });
  }

  async expireReservations() {
    const expired = await this.prisma.order.findMany({
      where: { reservedUntil: { lte: new Date() }, status: 'PENDING', razorpayPaymentId: null },
      distinct: ['checkoutId'], select: { checkoutId: true, razorpayOrderId: true },
    });
    for (const { checkoutId, razorpayOrderId } of expired) {
      if (!checkoutId || !razorpayOrderId || !(await this.razorpay.canRelease(razorpayOrderId))) continue;
      await this.prisma.$transaction(async tx => {
        const orders = await tx.order.findMany({ where: { checkoutId }, include: { items: true } });
        const changed = await tx.order.updateMany({
          where: { checkoutId, status: 'PENDING', razorpayOrderId, razorpayPaymentId: null, reservedUntil: { lte: new Date() } },
          data: { status: 'CANCELLED', reservedUntil: null, stockDebited: false },
        });
        if (!changed.count) return;
        if (changed.count !== orders.length) throw new BadRequestException('Checkout already changed.');
        for (const order of orders) await this.restoreStock(tx, order);
      });
    }
  }

  private async restoreStock(tx: Prisma.TransactionClient, order: Prisma.OrderGetPayload<{ include: { items: true } }>) {
    if (order.stockDebited) {
      for (const item of order.items) {
        await tx.product.update({ where: { id: item.productId }, data: { availableStock: { increment: item.quantity } } });
      }
    } else {
      await tx.b2BInquiry.updateMany({
        where: { orderId: order.id, status: 'ORDERED' }, data: { status: 'ACCEPTED', orderId: null },
      });
    }
  }

  private readonly orderInclude = {
    items: {
      include: {
        product: {
          include: {
            translations: true,
            media: true,
          },
        },
      },
    },
  } as const;

  /** What the app needs to open Razorpay Checkout (never includes the secret) */
  private checkoutDetails(order: any, razorpayOrderId: string) {
    const firstTitle = order.items?.length === 1 ? order.items[0].title : null;
    return {
      provider: 'razorpay',
      keyId: this.razorpay.publicKeyId,
      testMode: this.razorpay.isTestMode,
      razorpayOrderId,
      amount: Math.round(Number(order.totalAmount) * 100),
      currency: order.currency || 'INR',
      description: firstTitle ? `Kala Vaani · ${firstTitle}` : 'Kala Vaani order',
    };
  }

  // Only delivered sales contribute to revenue.
  async getArtisanAnalytics(artisanId: string) {
    const MONTHS = 12;
    const sales = await this.prisma.order.findMany({
      where: {
        artisanId,
        status: { not: OrderStatus.CANCELLED },
        OR: [{ razorpayOrderId: null }, { razorpayPaymentId: { not: null } }],
      },
      select: { buyerId: true, status: true, totalAmount: true, createdAt: true },
    });

    const products = await this.prisma.product.findMany({
      where: { artisanId, status: { not: 'ARCHIVED' } },
      select: { pricing: { select: { aiRecommendedPrice: true } } },
    });
    const prices = products
      .map((p) => Number(p.pricing?.aiRecommendedPrice ?? 0))
      .filter((price) => price > 0);

    const openStatuses: OrderStatus[] = [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.SHIPPED];
    const round2 = (n: number) => Math.round(n * 100) / 100;

    // "YYYY-MM" in India time
    const monthKey = (date: Date) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' })
        .format(date)
        .slice(0, 7);
    const [nowYear, nowMonth] = monthKey(new Date()).split('-').map(Number);
    const monthly = Array.from({ length: MONTHS }, (_, i) => {
      const d = new Date(Date.UTC(nowYear, nowMonth - 1 - (MONTHS - 1 - i), 1));
      return { month: d.toISOString().slice(0, 7), revenue: 0, orders: 0 };
    });
    const byMonth = new Map(monthly.map((m) => [m.month, m]));
    for (const order of sales) {
      const bucket = byMonth.get(monthKey(order.createdAt));
      if (bucket && order.status === OrderStatus.DELIVERED) {
        bucket.revenue += Number(order.totalAmount);
        bucket.orders += 1;
      }
    }

    return {
      buyerCount: new Set(sales.map((o) => o.buyerId)).size,
      currentOrders: sales.filter((o) => openStatuses.includes(o.status)).length,
      totalOrders: sales.length,
      totalRevenue: round2(sales.filter(o => o.status === OrderStatus.DELIVERED).reduce((sum, o) => sum + Number(o.totalAmount), 0)),
      avgProductPrice: prices.length ? round2(prices.reduce((a, b) => a + b, 0) / prices.length) : null,
      productCount: products.length,
      monthly: monthly.map((m) => ({ ...m, revenue: round2(m.revenue) })),
    };
  }

  async getArtisanOrders(artisanId: string) {
    const orders = await this.prisma.order.findMany({
      where: { artisanId },
      include: {
        items: {
          include: {
            product: {
              include: {
                translations: true,
                media: true,
              },
            },
          },
        },
        buyer: {
          include: {
            profile: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return orders.map((order) => this.formatOrderResponse(order));
  }

  /**
   * Retrieves purchase history for a buyer.
   */
  async getBuyerOrders(buyerId: string) {
    const orders = await this.prisma.order.findMany({
      where: { buyerId },
      include: {
        items: {
          include: {
            product: {
              include: {
                translations: true,
                media: true,
              },
            },
          },
        },
        artisan: {
          include: {
            profile: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // The buyer's own star rating per product, so the app can show "Rate" or "Edit"
    const reviews = await this.prisma.review.findMany({
      where: { buyerId },
      select: { productId: true, rating: true, comment: true },
    });
    const myReviews = new Map(reviews.map((r) => [r.productId, r]));

    return orders.map((order) => {
      const formatted = this.formatOrderResponse(order);
      return {
        ...formatted,
        items: formatted.items?.map((item: any) => ({
          ...item,
          myReview: myReviews.get(item.productId) || null,
        })),
      };
    });
  }

  /**
   * Updates order lifecycle status (e.g. PENDING -> CONFIRMED -> SHIPPED -> DELIVERED).
   */
  async updateOrderStatus(
    orderId: string,
    userId: string,
    newStatus: OrderStatus,
    userRoles: string[],
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    const isAdmin = userRoles.includes('ADMIN');
    const isOrderArtisan = order.artisanId === userId;

    if (!isOrderArtisan && !isAdmin) {
      throw new ForbiddenException('Only the designated artisan or an admin can update this order');
    }

    const allowed: Record<OrderStatus, OrderStatus[]> = {
      PENDING: ['CONFIRMED', 'CANCELLED'],
      CONFIRMED: ['SHIPPED', 'CANCELLED'],
      SHIPPED: ['DELIVERED'], DELIVERED: [], CANCELLED: [],
    };
    if (!allowed[order.status].includes(newStatus) ||
        (order.razorpayOrderId && (!order.razorpayPaymentId || newStatus === 'CANCELLED'))) {
      throw new BadRequestException('Invalid transition or payment requires reconciliation.');
    }
    return this.prisma.$transaction(async tx => {
      const result = await tx.order.updateMany({
        where: { id: orderId, status: order.status },
        data: { status: newStatus, ...(newStatus === 'CANCELLED' && { stockDebited: false }) },
      });
      if (!result.count) throw new BadRequestException('Order already updated.');
      const updated = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: this.orderInclude });
      if (newStatus === 'CANCELLED') await this.restoreStock(tx, { ...updated, stockDebited: order.stockDebited });
      return this.formatOrderResponse(updated);
    });
  }

  private formatOrderResponse(order: any) {
    return {
      id: order.id,
      buyerId: order.buyerId,
      artisanId: order.artisanId,
      totalAmount: Number(order.totalAmount),
      currency: order.currency,
      status: order.status,
      shippingAddress: order.shippingAddress,
      buyerPhone: order.buyerPhone,
      buyerNotes: order.buyerNotes,
      paymentMethod: order.razorpayOrderId ? 'ONLINE' : 'COD',
      paymentStatus:
        order.razorpayPaymentId || (!order.razorpayOrderId && order.status === OrderStatus.DELIVERED)
          ? 'PAID'
          : 'PENDING',
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      buyerName: order.buyer?.profile?.fullName || order.buyer?.email || 'Customer',
      artisanName: order.artisan?.profile?.fullName || 'Artisan Partner',
      items: order.items?.map((item: any) => {
        const p = item.product;
        const translation = p?.translations?.[0];
        const thumbnail =
          p?.media?.find((m: any) => m.mediaType === MediaType.PROCESSED_PHOTO)?.url ||
          p?.media?.find((m: any) => m.mediaType === MediaType.ORIGINAL_PHOTO)?.url ||
          p?.media?.[0]?.url ||
          null;

        return {
          id: item.id,
          productId: item.productId,
          title: translation?.title || 'Handmade Craft Item',
          quantity: item.quantity,
          priceAtPurchase: Number(item.priceAtPurchase),
          thumbnailUrl: thumbnail,
        };
      }) || [],
    };
  }
}

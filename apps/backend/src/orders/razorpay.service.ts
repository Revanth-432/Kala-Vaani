import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';

export interface GatewayPayment {
  id: string;
  order_id: string;
  status: string;
  amount: number;
  currency: string;
  amount_refunded?: number;
}

export interface RazorpayOrder {
  id: string;
  amount: number; // paise
  currency: string;
}

/**
 * Minimal Razorpay client (Orders API + signature check) using plain fetch.
 * Keys come from RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET — use the rzp_test_ keys
 * from the Razorpay Dashboard (Test Mode) for the demo. The secret never leaves the server.
 */
@Injectable()
export class RazorpayService {

  constructor(private readonly config: ConfigService) {}

  private get keyId(): string {
    return (this.config.get<string>('RAZORPAY_KEY_ID') || '').trim();
  }

  private get keySecret(): string {
    return (this.config.get<string>('RAZORPAY_KEY_SECRET') || '').trim();
  }

  isConfigured(): boolean {
    return this.keyId.startsWith('rzp_') && this.keySecret.length > 0;
  }

  /** Safe to send to the app (the checkout needs it) */
  get publicKeyId(): string {
    return this.keyId;
  }

  get isTestMode(): boolean {
    return this.keyId.startsWith('rzp_test_');
  }

  async createOrder(
    amountInRupees: number,
    receipt: string,
    notes: Record<string, string> = {},
  ): Promise<RazorpayOrder> {
    const amount = Math.round(amountInRupees * 100);
    const data = await this.request('orders', { amount, currency: 'INR', receipt: receipt.slice(0, 40), notes });
    if (!data?.id || data.amount !== amount || data.currency !== 'INR') {
      throw new ServiceUnavailableException('Gateway order mismatch.');
    }
    return { id: data.id, amount, currency: data.currency };
  }

  verifyWebhook(body: Buffer, signature: string): boolean {
    const secret = this.config.get<string>('RAZORPAY_WEBHOOK_SECRET')?.trim();
    if (!secret || !body || !/^[a-f0-9]{64}$/i.test(signature || '')) return false;
    const expected = createHmac('sha256', secret).update(body).digest();
    return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
  }

  linkedAccount(artisanId: string): string {
    let account: unknown;
    try {
      account = JSON.parse(this.config.get<string>('RAZORPAY_LINKED_ACCOUNTS') || '{}')[artisanId];
    } catch { /* fail closed */ }
    if (typeof account !== 'string' || !/^acc_[a-zA-Z0-9]+$/.test(account)) {
      throw new ServiceUnavailableException('No verified linked account configured for this artisan.');
    }
    return account;
  }

  private async request(path: string, data?: object) {
    if (!this.isConfigured()) throw new ServiceUnavailableException('Payments unavailable.');
    try {
      const auth = Buffer.from(this.keyId + ':' + this.keySecret).toString('base64');
      const res = await fetch('https://api.razorpay.com/v1/' + path, {
        headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/json' },
        method: data ? 'POST' : 'GET', body: data ? JSON.stringify(data) : undefined,
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error();
      return await res.json();
    } catch {
      throw new ServiceUnavailableException('Unable to confirm gateway response.');
    }
  }

  async payments(id: string): Promise<GatewayPayment[]> {
    const response = await this.request('orders/' + encodeURIComponent(id) + '/payments');
    if (!Array.isArray(response?.items)) throw new ServiceUnavailableException('Invalid payment response.');
    return response.items;
  }

  async moveFunds(paymentId: string, orderId: string, amount: number, account?: string) {
    const base = 'payments/' + encodeURIComponent(paymentId);
    const notes = { kala_order: orderId };
    if (!account) return this.request(base + '/refund', { amount, notes, speed: 'normal' });
    const response = await this.request(base + '/transfers', {
      transfers: [{ account, amount, currency: 'INR', notes }],
    });
    return response?.items?.[0];
  }

  async movement(id: string, refund: boolean) {
    return this.request((refund ? 'refunds/' : 'transfers/') + encodeURIComponent(id));
  }

  async canRelease(id: string): Promise<boolean> {
    try {
      return (await this.payments(id)).every(payment => payment.status === 'failed');
    } catch {
      return false;
    }
  }

  /** Checks razorpay_signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret) */
  verifySignature(razorpayOrderId: string, razorpayPaymentId: string, signature: string): boolean {
    const expected = createHmac('sha256', this.keySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(signature || '');
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

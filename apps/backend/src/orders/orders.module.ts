import { Module } from '@nestjs/common';
import { OrdersController, PaymentWebhookController } from './orders.controller';
import { OrdersService } from './orders.service';
import { RazorpayService } from './razorpay.service';

@Module({
  controllers: [OrdersController, PaymentWebhookController],
  providers: [OrdersService, RazorpayService],
  exports: [OrdersService],
})
export class OrdersModule {}

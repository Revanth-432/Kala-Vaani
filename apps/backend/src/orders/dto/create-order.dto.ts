import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsInt,
  Max,
  Matches,
  ArrayMaxSize,
  IsPositive,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class OrderItemDto {
  @ApiProperty({
    description: 'UUID of the product craft',
    example: 'd3b07384-d113-46fb-9c8e-a619001e9d1a',
  })
  @IsUUID()
  @IsNotEmpty()
  productId!: string;

  @ApiProperty({
    description: 'Quantity to purchase',
    example: 2,
    minimum: 1,
  })
  @IsInt()
  @Max(2147483647)
  @Min(1)
  quantity!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  expectedPrice?: number;
}

export class CreateOrderDto {
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{8,80}$/)
  requestId?: string;


  @ApiProperty({
    description: 'List of order items',
    type: [OrderItemDto],
  })
  @ArrayMaxSize(100)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items!: OrderItemDto[];

  @ApiProperty()
  @Matches(/\S/)
  @IsString()
  shippingAddress!: string;

  @ApiProperty()
  @Matches(/\S/)
  @IsString()
  buyerPhone!: string;

  @ApiPropertyOptional({
    description: 'Special requests or custom specifications',
    example: 'Please wrap carefully as this is a Diwali festive gift.',
  })
  @IsOptional()
  @IsString()
  buyerNotes?: string;

  @ApiPropertyOptional({
    description: 'COD = cash on delivery (default), ONLINE = pay now with Razorpay (UPI / card / net banking)',
    enum: ['COD', 'ONLINE'],
    default: 'COD',
  })
  @IsOptional()
  @IsIn(['COD', 'ONLINE'])
  paymentMethod?: 'COD' | 'ONLINE';

  @ApiPropertyOptional({
    description:
      'Accepted bulk request to pay for. Its product, quantity and agreed price are used instead of items.',
  })
  @IsOptional()
  @IsUUID()
  inquiryId?: string;
}

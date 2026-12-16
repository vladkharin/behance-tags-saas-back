import { IsIn, IsNotEmpty, IsString, IsUUID } from 'class-validator';

export class CreatePaymentDto {
  @IsUUID()
  expectedUserId!: string;

  @IsString()
  @IsNotEmpty({ message: 'Target (тариф или пакет) обязателен' })
  target!: string;

  @IsIn(['PLAN', 'FUEL'], { message: 'type должен быть PLAN или FUEL' })
  type!: 'PLAN' | 'FUEL';

  @IsIn(['RUB', 'USD'], { message: 'currency должен быть RUB или USD' })
  currency!: 'RUB' | 'USD';
}

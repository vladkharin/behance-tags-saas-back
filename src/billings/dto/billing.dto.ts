import { IsIn, IsNotEmpty, IsString, IsUUID } from 'class-validator';

export class CreatePaymentDto {
  @IsUUID()
  expectedUserId!: string;

  @IsString()
  @IsNotEmpty({ message: 'Target (тариф или пакет) обязателен' })
  target!: string;

  @IsIn(['PLAN', 'FUEL', 'WORKSHOP'], {
    message: 'type должен быть PLAN, FUEL или WORKSHOP',
  })
  type!: 'PLAN' | 'FUEL' | 'WORKSHOP';

  @IsIn(['RUB', 'USD'], { message: 'currency должен быть RUB или USD' })
  currency!: 'RUB' | 'USD';
}

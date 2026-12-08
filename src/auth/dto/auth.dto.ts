import {
  ACQUISITION_SOURCES,
  PUBLIC_LANDING_PATTERN,
} from '../../events/acquisition';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
  Matches,
  IsUUID,
  IsIn,
  IsBoolean,
  MaxLength,
} from 'class-validator';

export class RegisterDto {
  @IsOptional() @IsUUID() visitorId?: string;
  @IsOptional() @IsIn(ACQUISITION_SOURCES) acquisitionSource?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(PUBLIC_LANDING_PATTERN)
  acquisitionLandingPath?: string;
  @IsOptional() @IsBoolean() analyticsInternal?: boolean;

  @IsEmail({}, { message: 'Некорректный формат email' })
  @IsNotEmpty({ message: 'Email обязателен' })
  email!: string;

  @IsString()
  @MinLength(6, { message: 'Пароль должен содержать минимум 6 символов' })
  password!: string;

  @IsOptional()
  @IsString()
  name?: string;
}

export class LoginDto {
  @IsEmail({}, { message: 'Некорректный формат email' })
  @IsNotEmpty({ message: 'Email обязателен' })
  email!: string;

  @IsString()
  @IsNotEmpty({ message: 'Пароль обязателен' })
  password!: string;
}

export class VerifyCodeDto {
  @IsEmail({}, { message: 'Некорректный формат email' })
  @IsNotEmpty({ message: 'Email обязателен' })
  email!: string;

  @IsString()
  @IsNotEmpty({ message: 'Код подтверждения обязателен' })
  @Matches(/^\d{6}$/, { message: 'Код должен содержать 6 цифр' })
  code!: string;
}

export class ResendCodeDto {
  @IsEmail({}, { message: 'Некорректный формат email' })
  @IsNotEmpty({ message: 'Email обязателен' })
  email!: string;
}

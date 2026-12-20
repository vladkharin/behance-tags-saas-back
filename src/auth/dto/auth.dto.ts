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
  IsObject,
  ValidateNested,
  ValidateIf,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  normalizeBehanceProjectUrl,
  PENDING_PROJECT_URL_MAX_LENGTH,
} from '../pending-project';

@ValidatorConstraint({ name: 'behanceProjectUrl', async: false })
class BehanceProjectUrlConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return normalizeBehanceProjectUrl(value) !== null;
  }

  defaultMessage(): string {
    return 'Укажите ссылку на проект Behance';
  }
}

export class PendingProjectDto {
  // Implicit conversion must not turn a number/object into a URL string.
  @Transform(
    (params: TransformFnParams): unknown =>
      (params.obj as { url?: unknown }).url,
    { toClassOnly: true },
  )
  @IsString()
  @MaxLength(PENDING_PROJECT_URL_MAX_LENGTH)
  @Validate(BehanceProjectUrlConstraint)
  url!: string;
}

export class RegisterDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => PendingProjectDto)
  pendingProject?: PendingProjectDto;

  @IsOptional() @IsUUID('4') entryId?: string;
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

export class ClearPendingProjectDto {
  @Transform(
    (params: TransformFnParams): unknown =>
      (params.obj as { draftId?: unknown }).draftId,
    { toClassOnly: true },
  )
  @IsUUID('4')
  draftId!: string;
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

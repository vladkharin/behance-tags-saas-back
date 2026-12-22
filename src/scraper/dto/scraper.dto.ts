import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  ValidateIf,
  IsIn,
  IsUUID,
  IsInt,
  Min,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  ArrayMaxSize,
  MaxLength,
} from 'class-validator';

export class ProjectIdeasDto {
  @IsIn(['save', 'remove'])
  action!: 'save' | 'remove';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  phrases!: string[];
}

// Do not coerce the string "false" to true under implicit conversion.
const rawLabel = ({ obj }: { obj: Record<string, unknown> }) =>
  obj.isCompetitor;

export class ProjectLabelDto {
  @Transform(rawLabel)
  @IsBoolean()
  isCompetitor!: boolean;
}

export class ImportCaseDto {
  @IsOptional()
  @Transform(rawLabel)
  @IsBoolean()
  isCompetitor?: boolean;

  @IsUrl({}, { message: 'Укажите корректный URL кейса Behance' })
  @IsNotEmpty({ message: 'URL кейса обязателен' })
  url!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  tags?: string[];
}

export class QuoteIdDto {
  @IsUUID('4', {
    message: 'Обновите страницу и сначала рассчитайте стоимость.',
  })
  id!: string;
}
export class ConfirmImportDto extends QuoteIdDto {
  @ValidateIf((_dto, value: unknown) => value !== undefined)
  @IsBoolean()
  oneTime?: boolean;

  @IsInt()
  @Min(1)
  cost!: number;

  @ValidateIf((_dto, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsString({ each: true })
  selected?: string[];
}

export class ToggleScheduleDto {
  @IsBoolean({
    message: 'isScheduled должно быть булевым значением (true/false)',
  })
  isScheduled!: boolean;
}

export class AnalyzeProjectDto {
  @IsOptional()
  @IsArray({ message: 'tags должен быть массивом строк' })
  @ArrayMaxSize(500)
  @MaxLength(120, { each: true })
  @IsString({ each: true, message: 'Каждый тег должен быть строкой' })
  tags?: string[];
}

export class ToggleTagChartDto {
  @IsString({ message: 'tagName должен быть строкой' })
  @IsNotEmpty({ message: 'tagName обязателен' })
  tagName!: string;

  @IsBoolean({ message: 'state должно быть булевым значением' })
  state!: boolean;
}

export class ToggleAllTagsChartDto {
  @IsBoolean({ message: 'state должно быть булевым значением' })
  state!: boolean;
}

export class SelectedTagsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  selected!: string[];

  @IsString()
  @MaxLength(32)
  revision!: string;
}

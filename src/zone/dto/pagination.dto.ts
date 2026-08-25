import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Min } from 'class-validator';
import { ToBoolean } from 'src/common/decorators/to-boolean.decorator';

export class PaginationZoneDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  page?: number = 1;

  @ApiPropertyOptional({ default: 10, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  limit?: number = 10;

  @ApiPropertyOptional({
    description:
      'When true, returns every matching record without pagination. Used by views that need the full list (e.g. dropdowns).',
  })
  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  all?: boolean;
}

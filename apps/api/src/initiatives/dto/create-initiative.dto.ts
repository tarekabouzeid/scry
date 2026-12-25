import { ApiPropertyOptional, ApiProperty } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  MaxLength,
  MinLength,
} from "class-validator";
import { initiativeStatusEnum, initiativeTierEnum } from "@scry/db";
import { IsDay, OptionalNotNull, Trimmed } from "../../common/validators";

export class CreateInitiativeDto {
  @ApiProperty()
  @Trimmed()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty()
  @Trimmed()
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  summary!: string;

  @ApiPropertyOptional({ enum: initiativeStatusEnum.enumValues })
  @OptionalNotNull()
  @IsIn(initiativeStatusEnum.enumValues)
  status?: (typeof initiativeStatusEnum.enumValues)[number];

  @ApiPropertyOptional({ enum: initiativeTierEnum.enumValues })
  @OptionalNotNull()
  @IsIn(initiativeTierEnum.enumValues)
  tier?: (typeof initiativeTierEnum.enumValues)[number];

  @ApiPropertyOptional({ description: "Defaults to the submitter's own team." })
  @OptionalNotNull()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({ description: "Defaults to the submitter." })
  @OptionalNotNull()
  @IsUUID()
  contactPerson?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDay()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDay()
  targetDate?: string;

  @ApiPropertyOptional({ type: [String] })
  @OptionalNotNull()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ description: "Optional convenience link — never a dependency." })
  @IsOptional()
  @IsUrl()
  externalLink?: string;

  @ApiPropertyOptional({ description: "Why it's on hold; kept only while the status is on_hold." })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  holdReason?: string | null;

  @ApiPropertyOptional({
    description: "Only the owning team, the submitter, the contact and admins can see it.",
  })
  @OptionalNotNull()
  @IsBoolean()
  restricted?: boolean;
}

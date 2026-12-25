import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { OptionalNotNull, Trimmed } from "../../common/validators";

// Admin-only — matches the doc's "admins can correct any team's
// org-unit/country tag afterward" (name is included for completeness).
export class UpdateTeamDto {
  @ApiPropertyOptional()
  @OptionalNotNull()
  @Trimmed()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  orgUnit?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;
}

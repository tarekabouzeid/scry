import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional, IsUUID } from "class-validator";
import { OptionalNotNull } from "../../common/validators";

// Admin-only — correcting a user's team assignment or role.
export class UpdateUserDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  teamId?: string | null;

  @ApiPropertyOptional({ enum: ["member", "admin"] })
  @OptionalNotNull()
  @IsIn(["member", "admin"])
  role?: "member" | "admin";

  @ApiPropertyOptional({ description: "Runs their team (only for someone in a team)." })
  @OptionalNotNull()
  @IsBoolean()
  teamAdmin?: boolean;
}

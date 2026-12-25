import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean } from "class-validator";
import { OptionalNotNull } from "../../common/validators";

export class PreferencesDto {
  @ApiPropertyOptional({ description: "Email me my notifications as they arrive." })
  @OptionalNotNull()
  @IsBoolean()
  emailNotifications?: boolean;
}

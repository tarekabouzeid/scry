import { PartialType } from "@nestjs/swagger";
import { CreateInitiativeDto } from "./create-initiative.dto";

export class UpdateInitiativeDto extends PartialType(CreateInitiativeDto, {
  // Leaving a field out is fine; null only where the field itself allows it.
  skipNullProperties: false,
}) {}

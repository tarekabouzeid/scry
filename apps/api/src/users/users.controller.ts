import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { SessionAuthGuard } from "../auth/guards/session-auth.guard";
import { AdminGuard } from "../auth/guards/admin.guard";
import { UsersService } from "./users.service";
import { UpdateUserDto } from "./dto/update-user.dto";
import { ListUsersQueryDto } from "./dto/list-users.query.dto";
import { PatService } from "../auth/pat.service";
import { AuditService } from "../audit/audit.service";
import { parseIds } from "../common/ids";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/types";

@ApiTags("users")
@ApiBearerAuth()
@UseGuards(SessionAuthGuard)
@Controller("users")
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly pats: PatService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListUsersQueryDto) {
    return this.users.list(query, user.role === "admin");
  }

  /** Several people by id (`ids=a,b,…`, at most 200), e.g. to name contacts. */
  @Get("lookup")
  lookup(@Query("ids") ids?: string) {
    return this.users.lookup(parseIds(ids, "ids"));
  }

  /** How many people there are: in all, admins, without a team, and per team. */
  @Get("counts")
  @UseGuards(AdminGuard)
  counts() {
    return this.users.counts();
  }

  @Get(":id")
  get(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return user.role === "admin" || user.id === id
      ? this.users.getOrThrow(id)
      : this.users.getDirectoryEntry(id);
  }

  @Patch(":id")
  @UseGuards(AdminGuard)
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.users.update(user, id, dto);
  }

  /** Cut someone off: ends their sessions, API tokens and AI tools, and blocks sign-in. */
  @Post(":id/deactivate")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  deactivate(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.users.deactivate(user, id);
  }

  @Post(":id/reactivate")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  reactivate(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.users.reactivate(user, id);
  }

  /** Someone's API tokens: names, access and dates, never the tokens themselves. */
  @Get(":id/tokens")
  @UseGuards(AdminGuard)
  async tokens(@Param("id", ParseUUIDPipe) id: string) {
    await this.users.getOrThrow(id);
    return this.pats.list(id);
  }

  /** Revoke one of them (a leaked script token, say); everything else keeps working. */
  @Delete(":id/tokens/:tokenId")
  @HttpCode(204)
  @UseGuards(AdminGuard)
  async revokeToken(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("tokenId", ParseUUIDPipe) tokenId: string,
  ) {
    const person = await this.users.getOrThrow(id);
    const token = await this.pats.revoke(id, tokenId);
    if (!token) throw new NotFoundException("Token not found");
    await this.audit.record(
      user,
      "token.revoked",
      `${user.name} revoked ${person.name}'s API token${token.name ? ` "${token.name}"` : ""}`,
      { targetType: "user", targetId: id, data: { tokenId, name: token.name } },
    );
  }

  /** Sign someone out everywhere; their next sign-in links their account by email again. */
  @Post(":id/reset-access")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  resetAccess(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.users.resetAccess(user, id);
  }
}

import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
} from "discord.js";
import type { GuildBlueprint } from "../schema/blueprint.js";
import { buildSlashCommands } from "./commands.js";
import type { BotContext } from "./context.js";
import { registerBotEvents } from "./events.js";

export function createDiscordClient(blueprint: GuildBlueprint, forBotRuntime: boolean): Client {
  const intents: GatewayIntentBits[] = [GatewayIntentBits.Guilds];

  if (forBotRuntime) {
    intents.push(
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildMessages,
    );
    if (blueprint.bot.logging.messageDelete || blueprint.bot.logging.messageEdit) {
      intents.push(GatewayIntentBits.MessageContent);
    }
  }

  return new Client({ intents });
}

export async function registerGuildCommands(
  token: string,
  clientId: string,
  guildId: string,
  blueprint: GuildBlueprint,
): Promise<number> {
  const commands = buildSlashCommands(blueprint);
  const rest = new REST({ version: "10" }).setToken(token);
  await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
    body: commands,
  });
  return commands.length;
}

export async function startBot(
  token: string,
  clientId: string | undefined,
  guildId: string,
  ctx: BotContext,
  syncCommandsOnStart: boolean,
): Promise<void> {
  if (syncCommandsOnStart && clientId) {
    const count = await registerGuildCommands(token, clientId, guildId, ctx.blueprint);
    console.log(`[bot] Registered ${count} slash command(s) for guild ${guildId}`);
  }

  const client = createDiscordClient(ctx.blueprint, true);
  registerBotEvents(client, ctx);

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(
      `[bot] Online as ${readyClient.user.tag} — managing "${ctx.blueprint.brand.name}" (guild ${guildId})`,
    );
    readyClient.user.setActivity(ctx.blueprint.brand.name, {
      type: ActivityType.Watching,
    });

    const guild = await readyClient.guilds.fetch(guildId).catch(() => null);
    if (guild) {
      await Promise.all([guild.roles.fetch(), guild.channels.fetch()]);
    } else {
      console.warn(`[bot] Warning: Bot is not in guild ${guildId}`);
    }
  });

  const shutdown = async (signal: string) => {
    console.log(`\n[bot] Received ${signal}, shutting down...`);
    client.destroy();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await client.login(token);
}

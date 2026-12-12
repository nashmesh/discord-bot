import {
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  REST,
  User as DiscordUser,
  Message,
  MessageFlags,
  Routes,
  ApplicationCommandOptionType,
  TextChannel,
} from "discord.js";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import path, { dirname } from "path";
import protobufjs from "protobufjs";
import crypto from "crypto";
import mqtt from "mqtt";

import FifoCache from "./src/FifoCache";
import MeshPacketCache, {
  PacketGroup,
  ServiceEnvelope,
} from "./src/MeshPacketCache";
import meshRedis from "./src/MeshRedis";
import meshDB from "./src/MeshDB";
import coreScope from "./src/CoreScope";
import config from "./src/Config";
import logger, { CommandLogEntry } from "./src/Logger";
import { CommandMessageType, CommandType, commands, commandsForGuild, findCommand, messageCommands } from "./src/Commands";
import { Platform as MqttPlatform } from "./src/mqtt/Platform";
import { Platform as MessagePlatform } from "./src/processor/Platform";
import LinkCommandMessage from "./src/commands/message/LinkCommandMessage";
import { loadOperatorCommand } from "./src/commands/operator/OperatorCommandLoader";
import { DiscordError } from "errors/error";
import { NodeError } from "errors/NodeError";
import HelpCommand from "./src/commands/HelpCommand";
import linkTypeCache from "./src/cache/LinkTypeCache";
import LinksCommand, { ADD_MODAL_CUSTOM_ID, LIST_PAGE_CUSTOM_ID_PREFIX, LIST_TYPE_SELECT_CUSTOM_ID, REMOVE_CUSTOM_ID_PREFIX, REMOVE_TYPE_SELECT_CUSTOM_ID, SHOW_TYPE_SELECT_CUSTOM_ID } from "./src/commands/LinksCommand";
import LinkNodeCommand, { LINKNODE_MODAL_CUSTOM_ID } from "./src/commands/LinkNodeCommand";
import UnlinkNodeCommand, { UNLINKNODE_SELECT_CUSTOM_ID } from "./src/commands/UnlinkNodeCommand";
import FlagCommand, { FLAGS_NODE_SELECT_CUSTOM_ID, FLAGS_TOGGLE_CUSTOM_ID_PREFIX } from "./src/commands/FlagCommand";

// generate a pseduo uuid kinda thing to use as an instance id
const INSTANCE_ID = (() => {
  return crypto.randomBytes(4).toString("hex");
})();
logger.init(INSTANCE_ID);

const APP_VERSION = process.env.APP_VERSION ?? 'dev';
logger.info(`Starting Mesh Logger (v${APP_VERSION})`);

const RELOAD_COMMANDS = process.env["RELOAD_COMMANDS"] === "1";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// load protobufs
const root = new protobufjs.Root();
// Well-known google/protobuf/* imports (e.g. descriptor.proto, pulled in by
// meshtastic/field_metadata.proto) aren't in the meshtastic repo; use the copies
// bundled with protobufjs.
const protobufjsDir = path.dirname(createRequire(import.meta.url).resolve("protobufjs/package.json"));
root.resolvePath = (origin, target) =>
  target.startsWith("google/protobuf/")
    ? path.join(protobufjsDir, target)
    : path.join(__dirname, "src/protobufs", target);
root.loadSync("meshtastic/mqtt.proto");
const Data = root.lookupType("Data");
const ServiceEnvelope = root.lookupType("ServiceEnvelope");
const Position = root.lookupType("Position");
const User = root.lookupType("User");

export { Data, ServiceEnvelope, Position, User };

const discordMessageIdCache = new FifoCache<string, string>();
const meshPacketCache = new MeshPacketCache();

const client: Client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],
});

await config.init();
await meshRedis.init(config.content?.redis.dsn);
await meshDB.init();

if (config.content?.corescope?.baseUrl) {
  coreScope.init(config.content.corescope.baseUrl, config.content.corescope.hashRegionsTtlSeconds);
}

const linkTypeRows = await meshDB.client.linkType.findMany({
  select: { name: true },
});
linkTypeCache.seed(linkTypeRows.map((r) => r.name));
logger.info(`Loaded ${linkTypeRows.length} link type(s) into cache`);

const rest = new REST({ version: "10" }).setToken(config.content.discord.token);

// Register the slash command with Discord using the REST API.
(async () => {
  if (!RELOAD_COMMANDS) {
    logger.info("Skipping reloading commands");
    return;
  }
  try {
    logger.info("Started refreshing application (/) commands.");

    const help: CommandType = {
      name: "help",
      description: "View a help guide for a command",
      class: new HelpCommand,
      options: [],
    };
    commands.push(help);
    config.getGuilds().forEach(async (guildConfig) => {
      try {
        const guildCommands = commandsForGuild(guildConfig.guildId).filter(command => command !== help);
        const guildHelp: CommandType = {
          ...help,
          options: [{
            name: "command",
            type: ApplicationCommandOptionType.String,
            description: "The command to lookup",
            required: false,
            choices: guildCommands.map(({ name }) => ({ name, value: name })),
          }],
        };
        await rest.put(
          Routes.applicationGuildCommands(config.content.discord.clientId, guildConfig.guildId),
          { body: [...guildCommands, guildHelp].map(({ name, description, options }) => ({ name, description, options })) },
        );
        logger.info(`Successfully reloaded application (/) commands.`);
      } catch (error) {
        logger.error(error);
      }
    });
  } catch (error) {
    logger.error(error);
  }
})();

function buildStatusEmbed(type: 'online' | 'offline'): EmbedBuilder {
  const now = new Date();
  if (type === 'online') {
    return new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('Bot Online')
      .setDescription(`The bot has started and is ready.\n**Version:** \`${APP_VERSION}\``)
      .setTimestamp(now);
  }
  return new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle('Bot Offline')
    .setDescription('The bot is shutting down.')
    .setTimestamp(now);
}

async function broadcastStatus(type: 'online' | 'offline'): Promise<void> {
  const embed = buildStatusEmbed(type);
  const sends: Promise<any>[] = [];
  client.guilds.cache.forEach((guild) => {
    if (!config.hasGuild(guild.id)) return;
    const guildConfig = config.getGuildConfig(guild.id);
    const channelId = guildConfig?.homeChannel
      ?? config.getDiscordChannelForMeshChannel(guild.id, 'default');
    if (!channelId) return;
    const channel = guild.channels.cache.find(
      (ch) => ch.id === channelId && ch.isTextBased()
    ) as TextChannel | undefined;
    if (channel) sends.push(channel.send({ embeds: [embed] }));
  });
  await Promise.allSettled(sends);
}

async function shutdown(): Promise<void> {
  logger.info('Shutting down...');
  if (config.content.announceStatus !== false) {
    try {
      await Promise.race([
        broadcastStatus('offline'),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    } catch (e) {
      logger.error(e);
    }
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// When Discord client is ready, start the MQTT connection.
client.once("ready", async () => {
  const user = client.user;

  if (user === null) {
    return;
  }

  let loaded = false;
  client.guilds.cache.forEach((guild) => {
    const guildConfig = config.getGuildConfig(guild.id);

    if (guildConfig === undefined) {
      return;
    }

    const bot = guild.members.cache.get(user.id);
    bot?.setNickname(
      guildConfig.nickname ?? config.content?.discord.nickname ?? 'Meshtastic Bot'
    );

    logger.info(`Logged in as ${guild.members.cache.get(user.id)?.nickname} on ${guild.name}!`);
    loaded = true;
  })

  if (!loaded) {
    logger.error("No channels found to join");
    return;
  }

  if (config.content.announceStatus !== false) {
    await broadcastStatus('online');
  }

  // Connect to the MQTT broker.
  const mqttClient = mqtt.connect(config.content.mqtt.host ?? 'mqtt.tnmesh.org', {
    username: config.content.mqtt.username,
    password: config.content.mqtt.password,
  });

  const buildSlashCommandLine = (interaction: { commandName: string; options: { data: { name: string; type?: number; value?: unknown; options?: { name: string; value?: unknown }[] }[] } }): string => {
    const parts = [`/${interaction.commandName}`];
    for (const opt of interaction.options.data) {
      // Subcommand (type 1) or SubcommandGroup (type 2): push name then nested options
      if (opt.type === 1 || opt.type === 2) {
        parts.push(opt.name);
        for (const sub of opt.options ?? []) {
          if (sub.value !== undefined && sub.value !== null) parts.push(`${sub.name}:${sub.value}`);
        }
      } else if (opt.value !== undefined && opt.value !== null) {
        parts.push(`${opt.name}:${opt.value}`);
      }
    }
    return parts.join(' ');
  };

  const getMessageCommand = (commandName: string): CommandMessageType | undefined => {
    return messageCommands.filter((command: CommandMessageType) => command.name === commandName)
      .pop();
  }

  const getLinkCommand = (commandName: string): LinkCommandMessage | undefined => {
    if (!linkTypeCache.has(commandName)) return undefined;
    return new LinkCommandMessage(commandName);
  }

  // Message
  client.on("messageCreate", async (message: Message) => {
    const guild = message.guild;

    if (guild === null) {
      if (!config.content.discord.functions?.directMessageCommands) {
        logger.info(`Unhandled DM from ${message.author.globalName ?? 'Unknown User'}`);
        return;
      }

      const operators: string[] = config.content.discord.botOperators ?? [];
      if (!operators.includes(message.author.id)) {
        logger.info(`Unhandled DM from ${message.author.globalName ?? 'Unknown User'}`);
        return;
      }

      const parts = message.content.trim().split(/\s+/);
      const commandName = parts[0].toLowerCase();
      const args = parts.slice(1);

      logger.info(`[operator] ${message.author.globalName ?? message.author.id} used ${commandName}`);
      logger.command({ type: 'operator', command: [commandName, ...args].join(' '), userId: message.author.id, userName: message.author.globalName ?? message.author.username, guildId: null });
      const command = await loadOperatorCommand(commandName);
      if (command === null) {
        await message.reply(`Unknown command: \`${commandName}\``);
        return;
      }

      await command.handle(args, message);
      return;
    }

    if (!config.hasGuild(guild.id)) {
      return;
    }

    // Ignore messages sent from the bot
    if (message.author == client.user) {
      return;
    }

    let messageContent: string = message.content;
    if (messageContent.startsWith('!')) {
      // Remove the !
      messageContent = messageContent.substring(1, messageContent.length);
      let messageParts: string[] = messageContent.split(' ');

      // Grab command name and arguments
      let commandName = messageParts[0];
      let commandArguments = messageParts.slice(1, messageParts.length);

      // Is this a link command?
      const linkCommand: LinkCommandMessage | undefined = getLinkCommand(commandName);
      if (linkCommand !== undefined) {
        logger.info(`[linkCommand] ${message.author.displayName} used !${commandName}`);
        logger.command({ type: 'linkType', command: message.content.trim(), userId: message.author.id, userName: message.author.displayName, guildId: guild.id });
        await linkCommand.handle(message.guild, commandArguments, message);
        return;
      }

      // Otherwise, is this a generic command?
      const command: CommandMessageType | undefined = getMessageCommand(commandName);
      if (command === undefined) {
        return;
      }

      logger.info(`[messageCommand] ${message.author.displayName} used !${commandName}`);
      logger.command({ type: 'message', command: message.content.trim(), userId: message.author.id, userName: message.author.displayName, guildId: guild.id });
      (<CommandMessageType>command).class.handle(guild, commandArguments, message);
    }
  });

  // Interactions
  client.on("interactionCreate", async (interaction) => {
    const guild = interaction.guild;

    if (guild === null) {
      logger.info("Unhandled interaction");
      return;
    }

  if (!config.hasGuild(guild.id)) {
      return;
    }

    if (interaction.isAutocomplete()) {
      try {
        if (interaction.commandName === 'linknode') {
          await LinkNodeCommand.handleAutocomplete(interaction);
        } else if (interaction.commandName === 'flags') {
          await FlagCommand.handleAutocomplete(interaction);
        }
      } catch (error) {
        logger.error(`[autocomplete] ${error instanceof Error ? error.stack : error}`);
        await interaction.respond([]);
      }
      return;
    }

    if (interaction.isButton()) {
      logger.command({ type: 'button', command: interaction.customId, userId: interaction.user.id, userName: interaction.user.globalName ?? interaction.user.username, guildId: interaction.guildId });
      try {
        if (interaction.customId.startsWith(LIST_PAGE_CUSTOM_ID_PREFIX)) {
          logger.info(`[button] ${interaction.user.globalName} navigated links list`);
          await LinksCommand.handleListPage(interaction);
        } else if (interaction.customId.startsWith(FLAGS_TOGGLE_CUSTOM_ID_PREFIX)) {
          logger.info(`[button] ${interaction.user.globalName} toggled a flag`);
          await FlagCommand.handleToggle(interaction);
        }
      } catch (error) {
        logger.error(`[button] ${error instanceof Error ? error.stack : error}`);
        const content = error instanceof DiscordError ? error.message : 'Something went wrong.';
        await interaction.update({ content, embeds: [], components: [] });
      }
      return;
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId === ADD_MODAL_CUSTOM_ID) {
        logger.info(`[modal] ${interaction.user.globalName} submitted links-add modal`);
        logger.command({ type: 'modal', command: `${interaction.customId} url:${interaction.fields.getTextInputValue('links-add-url').trim()} types:${interaction.fields.getTextInputValue('links-add-types').trim()}`, userId: interaction.user.id, userName: interaction.user.globalName ?? interaction.user.username, guildId: interaction.guildId });
        try {
          await LinksCommand.handleAddModal(interaction);
        } catch (error) {
          logger.error(`[modal] ${error instanceof Error ? error.stack : error}`);
          await interaction.reply({ content: 'Something went wrong adding the link.', flags: MessageFlags.Ephemeral });
        }
      } else if (interaction.customId === LINKNODE_MODAL_CUSTOM_ID) {
        logger.info(`[modal] ${interaction.user.globalName} submitted linknode modal`);
        logger.command({ type: 'modal', command: interaction.customId, userId: interaction.user.id, userName: interaction.user.globalName ?? interaction.user.username, guildId: interaction.guildId });
        try {
          await LinkNodeCommand.handleModal(interaction);
        } catch (error) {
          logger.error(`[modal] ${error instanceof Error ? error.stack : error}`);
          const content = error instanceof DiscordError ? error.message : 'Something went wrong linking the node.';
          await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        }
      }
      return;
    }

    if (interaction.isStringSelectMenu()) {
      logger.command({ type: 'selectMenu', command: `${interaction.customId} values:${interaction.values.join(',')}`, userId: interaction.user.id, userName: interaction.user.globalName ?? interaction.user.username, guildId: interaction.guildId });
      try {
        if (interaction.customId === LIST_TYPE_SELECT_CUSTOM_ID) {
          logger.info(`[selectMenu] ${interaction.user.globalName} used links list type menu`);
          await LinksCommand.handleListTypeSelection(interaction);
        } else if (interaction.customId === SHOW_TYPE_SELECT_CUSTOM_ID) {
          logger.info(`[selectMenu] ${interaction.user.globalName} used links show type menu`);
          await LinksCommand.handleShowTypeSelection(interaction);
        } else if (interaction.customId === REMOVE_TYPE_SELECT_CUSTOM_ID) {
          logger.info(`[selectMenu] ${interaction.user.globalName} used links remove type menu`);
          await LinksCommand.handleRemoveTypeSelection(interaction);
        } else if (interaction.customId.startsWith(REMOVE_CUSTOM_ID_PREFIX)) {
          logger.info(`[selectMenu] ${interaction.user.globalName} used links remove url menu`);
          await LinksCommand.handleRemoveSelection(interaction);
        } else if (interaction.customId === UNLINKNODE_SELECT_CUSTOM_ID) {
          logger.info(`[selectMenu] ${interaction.user.globalName} used unlinknode select`);
          await UnlinkNodeCommand.handleSelection(interaction);
        } else if (interaction.customId === FLAGS_NODE_SELECT_CUSTOM_ID) {
          logger.info(`[selectMenu] ${interaction.user.globalName} used flags node select`);
          await FlagCommand.handleNodeSelection(interaction);
        }
      } catch (error) {
        logger.error(`[selectMenu] ${error instanceof Error ? error.stack : error}`);
        const content = error instanceof DiscordError ? error.message : 'Something went wrong.';
        await interaction.update({ content, embeds: [], components: [] });
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const commandName: string = interaction.commandName;
    const command = findCommand(commandName, interaction.guildId);

    if (command === undefined) {
      return;
    }

    if (command.auditUsage !== false) {
      logger.info(`[interactionCommand] ${interaction.user.globalName} used /${commandName}`);
      logger.command({ type: 'slash', command: buildSlashCommandLine(interaction), userId: interaction.user.id, userName: interaction.user.globalName ?? interaction.user.username, guildId: interaction.guildId });
    }
    try {
      await command.class.handle(interaction);
    } catch (error) {
      if (error instanceof DiscordError) {
        logger.error(`${interaction.user.globalName}: ${error.message}`);

        await interaction.reply({
            content: error.message,
            flags: MessageFlags.Ephemeral,
        });
        return;
      }

      logger.error(`${interaction.user.displayName}: ${error instanceof Error ? error.stack : error}`);

      await interaction.reply({
        content: 'Something went wrong with this command',
        flags: MessageFlags.Ephemeral,
      });
    }
  });

  // Collect packet groups every 5 seconds
  setInterval(async () => {
    const packetGroups = meshPacketCache.getDirtyPacketGroups();

    for (const packetGroup of packetGroups) {
      if (packetGroup.serviceEnvelopes[0].packetType === 'advert') {
        logger.info(`[packetProcessing] Processing advert group: ${packetGroup.id} (${packetGroup.serviceEnvelopes.length} observer(s))`);
        await MessagePlatform.routeAdvert(packetGroup, client);
        continue;
      }

      if (packetGroup.serviceEnvelopes[0].packet?.decoded?.portnum === 3) {
        logger.info("[packetProcessing] Processing packet group: " + packetGroup.id + " POSITION");
      } else {
        logger.info(
          "[packetProcessing] Processing packet group: " +
            packetGroup.id +
            " with text: " +
            packetGroup.serviceEnvelopes[0].packet.decoded.payload.toString(),
        );
      }

      let guildIds = config.getGuildsForTopic(packetGroup.serviceEnvelopes[0].topic);
      guildIds.forEach((guildId) => {
        let guild = client.guilds.cache.get(guildId);

        if (guild === undefined) {
          logger.error(`[packetProcessing] Failed sending to ${guildId}`);
          return;
        }

        logger.info(`[packetProcessing] Sending to ${guild.name}`);

        MessagePlatform.route(packetGroup, client, guild, discordMessageIdCache);
      })

    }
  }, 5000);

  mqttClient.on("error", (err) => {
    logger.error(`MQTT Client Error: ${err instanceof Error ? err.stack : err}`);
  });

  mqttClient.on("connect", () => {
    logger.info("Connected to MQTT broker");
    // Subscribe to the topic where your packets are published.
    mqttClient.subscribe("msh/US/#", (err) => {
      if (err) {
        logger.error(`Error subscribing to MQTT topic: ${err instanceof Error ? err.stack : err}`);
      } else {
        logger.info("Subscribed to MQTT topic msh/US/#");
      }
    });

    mqttClient.subscribe("meshcore/#", (err) => {
      if (err) {
        logger.error(`Error subscribing to MQTT topic: ${err instanceof Error ? err.stack : err}`);
      } else {
        logger.info("Subscribed to MQTT topic meshcore/#");
      }
    });
  });

  mqttClient.on("message", async (topic, message) => {
    await MqttPlatform.route(topic, message, meshPacketCache, client);
  });
});

// Log in to Discord.
client.login(config.content?.discord.token);

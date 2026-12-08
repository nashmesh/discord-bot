import { ApplicationCommandOptionType } from "discord.js";
import LinkNodeCommand from "@/commands/LinkNodeCommand";
import Command from "@/commands/Command"
import UnlinkNodeCommand from "@/commands/UnlinkNodeCommand";
import NodesCommand from "@/commands/NodesCommand";
import CommandMessage from "@/commands/message/CommandMessage";
import MqttCommand from "@/commands/message/MqttCommand";
// import TestCommand from "@/commands/TestCommand";
// import WhoisCommand from "@/commands/WhoisCommand";
// import WhoisMessageCommand from "@/commands/message/WhoisMessageCommand";
// import AnalyticsCommand from "@/commands/AnalyticsCommand";
// import MallaCommand from "@commands/malla/MallaCommand";
// import PositionCommand from "@commands/PositionCommand";
import FlagCommand from "@/commands/FlagCommand";
import LinksCommand from "@/commands/LinksCommand";
import SuggestCommand from "@/commands/SuggestCommand";

export type CommandType = {
  name: string;
  description: string;
  class: Command;
  options: OptionType[];
  availableInGuild?: (guildId: string | null) => boolean;
  auditUsage?: boolean;
};

export type CommandMessageType = {
  name: string;
  description: string;
  class: CommandMessage;
};

export type OptionType = {
  name: string;
  type?: ApplicationCommandOptionType;
  description: string;
  required?: boolean;
  autocomplete?: boolean;
  choices?: { name: string; value: string }[];
  options?: OptionType[];
}

export const messageCommands: CommandMessageType[] = [
  {
    name: "mqtt",
    description: "View MQTT details",
    class: new MqttCommand
  },
  // {
  //   name: "whois",
  //   description: "View information for a node that has been seen by an MQTT gateway",
  //   class: new WhoisMessageCommand
  // },
];

export const commands: CommandType[] = [
  {
    name: "linknode",
    description: "Claim a node you own, and only ones you own, and link it to your discord",
    class: new LinkNodeCommand,
    options: [
      {
        name: "nodeid",
        type: ApplicationCommandOptionType.String,
        description: "Meshtastic: 8-char hex (677d3afe) or Meshcore: 64-char public key",
        required: false,
        autocomplete: true,
      },
    ],
  },
  {
    name: "unlinknode",
    description: "Unlink a node from your discord",
    class: new UnlinkNodeCommand,
    options: [
      {
        name: "nodeid",
        type: ApplicationCommandOptionType.String,
        description: "Meshtastic: 8-char hex (677d3afe) or Meshcore: 64-char public key",
        required: false,
      },
    ],
  },
  // {
  //   name: "whois",
  //   description: "View information for a node that has been seen by an MQTT gateway",
  //   class: new WhoisCommand,
  //   options: [
  //     {
  //       name: "nodeid",
  //       type: ApplicationCommandOptionType.String,
  //       description: "The hex or integer node ID to view",
  //       required: true,
  //     },
  //   ],
  // },
  {
    name: "nodes",
    description: "View information for a node that has been seen by an MQTT gateway",
    class: new NodesCommand,
    options: [
      {
        name: "user",
        type: ApplicationCommandOptionType.User,
        description: "The user to lookup nodes for",
        required: false,
      },
    ],
  },
  {
    name: "links",
    description: "Manage and browse saved link types",
    class: new LinksCommand,
    options: [
      {
        name: "list",
        type: ApplicationCommandOptionType.Subcommand,
        description: "List all available link types",
      },
      {
        name: "show",
        type: ApplicationCommandOptionType.Subcommand,
        description: "Show links for a type",
        options: [
          {
            name: "type",
            type: ApplicationCommandOptionType.String,
            description: "The link type to show",
            required: false,
          },
        ],
      },
      {
        name: "add",
        type: ApplicationCommandOptionType.Subcommand,
        description: "Add one or more links",
        options: [
          {
            name: "type",
            type: ApplicationCommandOptionType.String,
            description: "Link type(s), comma-separated (e.g. antenna,cable)",
            required: false,
          },
        ],
      },
      {
        name: "remove",
        type: ApplicationCommandOptionType.Subcommand,
        description: "Remove links from a type",
        options: [
          {
            name: "type",
            type: ApplicationCommandOptionType.String,
            description: "Link type(s), comma-separated (e.g. antenna,cable)",
            required: false,
          },
        ],
      },
    ],
  },
  {
    name: "flags",
    description: "Manage flags for your nodes",
    class: new FlagCommand,
    options: [
      {
        name: "nodeid",
        type: ApplicationCommandOptionType.String,
        description: "Meshtastic: 8-char hex (677d3afe) or Meshcore: 64-char public key",
        required: false,
        autocomplete: true,
      },
    ],
  },
  {
    name: "suggest",
    description: "Request a private NashMesh suggestion form",
    class: new SuggestCommand,
    availableInGuild: (guildId) => Boolean(guildId && guildId === process.env.SUGGEST_GUILD_ID),
    auditUsage: false,
    options: [
      { name: "invite", type: ApplicationCommandOptionType.Subcommand, description: "Get your private invite link" },
      { name: "status", type: ApplicationCommandOptionType.Subcommand, description: "Check the suggestions you submitted" },
    ],
  },
];

export function commandsForGuild(guildId: string | null): CommandType[] {
  return commands.filter(command => !command.availableInGuild || command.availableInGuild(guildId));
}

export function findCommand(name: string, guildId: string | null): CommandType | undefined {
  return commandsForGuild(guildId).find(command => command.name === name);
}

export function findClassForCommand(name: string, guildId: string | null): Command | null {
  return findCommand(name, guildId)?.class ?? null;
}
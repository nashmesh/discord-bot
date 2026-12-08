import { ChatInputCommandInteraction, CacheType, MessageFlags, userMention, APIEmbedField } from "discord.js";
import Command from "@/commands/Command";
import { findClassForCommand } from "Commands";
import { Pagination } from "pagination.djs";

export default class HelpCommand extends Command {

    constructor() {
        super("help");
    }

    public async handle(interaction: ChatInputCommandInteraction<CacheType>): Promise<void> {
        const command = interaction.options.getString('command')?.toLowerCase();

        if (command === undefined) {
            await interaction.reply({
                content: 'To view help for a specific command, try `/helps command`',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const commandClass = findClassForCommand(command, interaction.guildId);
        if (commandClass === null) {
            await interaction.reply({
                content: 'To view help for a specific command, try `/helps command`',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const fields: APIEmbedField[] = commandClass.getHelpFields();

        if (fields.length === 0) {
            await interaction.reply({
                content: `\`/${command}\` is UI-driven. Run the command to get started.`,
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        const pagination = new Pagination(interaction);
        pagination.setFields(fields);
        pagination.setTitle(`Help Guide: /${command}`);
        pagination.paginateFields();
        pagination.setEphemeral(true);
        pagination.render();
    }
}
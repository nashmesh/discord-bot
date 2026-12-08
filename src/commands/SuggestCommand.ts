import { ChatInputCommandInteraction, MessageFlags } from "discord.js";
import Command from "@/commands/Command";
import logger from "@/Logger";
import { makeSuggestionURL, suggestionAllowed } from "@/Suggestions";

export default class SuggestCommand extends Command {
  constructor() {
    super("suggest");
  }

  public async handle(interaction: ChatInputCommandInteraction): Promise<void> {
    try {
      await this.respond(interaction);
    } catch {
      // An interaction response error can include the private invite URL or Discord token.
      logger.error("Failed to respond to suggestion command");
    }
  }

  private async respond(interaction: ChatInputCommandInteraction): Promise<void> {
    const {SUGGEST_GUILD_ID, SUGGEST_ROLE_ID, SUGGEST_BACKEND, SUGGEST_SERVICE_KEY, SUGGEST_WEB_URL} = process.env;
    const member = interaction.member;
    const roles = member ? (Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()]) : [];
    if (!member || !suggestionAllowed(SUGGEST_GUILD_ID,SUGGEST_ROLE_ID,interaction.guildId,roles,interaction.user.bot)) {
      await interaction.reply({content:'Suggestion intake is not available to you here.',flags:MessageFlags.Ephemeral});
      return;
    }
    await interaction.deferReply({flags:MessageFlags.Ephemeral});
    let text = 'Suggestion intake is temporarily unavailable.';
    try {
      if (!SUGGEST_BACKEND || !SUGGEST_SERVICE_KEY || !SUGGEST_WEB_URL) throw new Error('Intake not configured');
      const verb = interaction.options.getSubcommand();
      if (verb !== 'invite' && verb !== 'status') throw new Error('Unknown subcommand');
      const base = new URL(SUGGEST_BACKEND);
      if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
        throw new Error('Invalid suggestion backend URL');
      }
      if (!base.pathname.endsWith('/')) base.pathname += '/';
      const response = await fetch(new URL(`bot/${verb}`, base), {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(6000),
        headers:{'Content-Type':'application/json','Authorization':`Bearer ${SUGGEST_SERVICE_KEY}`},
        body:JSON.stringify({guild:interaction.guildId,user:interaction.user.id})
      });
      if (response.status === 429) text = 'Invite limit reached. Try again once an older invite is a week old.';
      if (response.ok) {
        const result = await response.json();
        if (verb === 'invite') {
          const {invite, expires} = result;
          if (!Number.isSafeInteger(expires)) throw new Error('Invalid expiry');
          text = `Open your private suggestion form: <${makeSuggestionURL(SUGGEST_WEB_URL, invite)}>\nSingle-use link. Expires <t:${expires}:R>. Don’t forward it.`;
        } else {
          const states: Record<string,string> = {pending:'queued',sending:'waiting for verification',published:'posted',review:'needs maintainer attention'};
          text = result.items.map((item:{id:number,publication:string,issue_url?:string}) => {
            if (!Number.isSafeInteger(item.id)) throw new Error('Invalid suggestion');
            const link = /^https:\/\/github\.com\/nashmesh\/(?:nashmesh\.github\.io|CoreScope)\/issues\/[0-9]+$/.test(item.issue_url || '') ? ` — <${item.issue_url}>` : '';
            return `Suggestion ${item.id}: ${states[item.publication] || 'received'}${link}`;
          }).join('\n') || 'No suggestions submitted yet.';
        }
      }
    } catch { /* Never send credentials, URLs from errors, or details about internal failures to Discord. */ }
    await interaction.editReply({content:text,allowedMentions:{parse:[]}});
  }
}

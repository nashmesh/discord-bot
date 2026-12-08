import {afterEach, test, vi} from 'vitest';
import assert from 'node:assert/strict';
import {suggestionAllowed, makeSuggestionURL} from '../src/Suggestions';
import {ChatInputCommandInteraction, MessageFlags} from 'discord.js';
import {findCommand, commandsForGuild} from '../src/Commands';
import Command from '../src/commands/Command';

vi.mock('MeshDB', () => ({default: {}}));
vi.mock('../src/MeshDB', () => ({default: {}}));
vi.mock('@/generated/prisma/client', () => ({PrismaClient: class {}}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function interaction(verb: string, roles: string[] = []) {
  const mock = {
    guildId: '1', member: {roles}, user: {id: '42', bot: false},
    options: {getSubcommand: () => verb},
    deferReply: vi.fn(), editReply: vi.fn(), reply: vi.fn(),
  };
  return {mock, input: mock as unknown as ChatInputCommandInteraction};
}

test('suggest uses the standard command registry and is scoped to the configured guild', () => {
  vi.stubEnv('SUGGEST_GUILD_ID', undefined);
  assert.equal(findCommand('suggest', '1'), undefined);
  vi.stubEnv('SUGGEST_GUILD_ID', '1');
  assert.equal(findCommand('suggest', '2'), undefined);
  assert.equal(commandsForGuild('2').some(c => c.name === 'suggest'), false);
  const command = findCommand('suggest', '1');
  assert.ok(command?.class instanceof Command);
  assert.equal(command.auditUsage, false);
  assert.deepEqual(command.options.map(option => option.name), ['invite', 'status']);
  assert.equal(commandsForGuild('1').find(c => c.name === 'suggest'), command);
  assert.ok(findCommand('flags', '2')?.class instanceof Command);
});

test('the registered command denies ineligible members and keeps invites and status private', async () => {
  vi.stubEnv('SUGGEST_GUILD_ID', '1');
  vi.stubEnv('SUGGEST_ROLE_ID', '9');
  vi.stubEnv('SUGGEST_BACKEND', 'https://backend.example.org/suggest');
  vi.stubEnv('SUGGEST_SERVICE_KEY', 'fixture');
  vi.stubEnv('SUGGEST_WEB_URL', 'https://suggest.example.org/');
  const invite = `${'a'.repeat(32)}.${'b'.repeat(64)}`;
  const fetch = vi.fn((url: URL) => Response.json(url.pathname.endsWith('/invite')
    ? {invite, expires: 123}
    : {items: [{id: 2, publication: 'published', issue_url: 'https://github.com/nashmesh/CoreScope/issues/77'}]}));
  vi.stubGlobal('fetch', fetch);
  const command = findCommand('suggest', '1')!.class;
  const denied = interaction('invite', ['8']);
  await command.handle(denied.input);
  assert.equal(denied.mock.reply.mock.calls[0][0].flags, MessageFlags.Ephemeral);
  assert.equal(fetch.mock.calls.length, 0);
  for (const verb of ['invite', 'status']) {
    const {mock, input} = interaction(verb, ['9']);
    await command.handle(input);
    assert.deepEqual(mock.deferReply.mock.calls[0][0], {flags: MessageFlags.Ephemeral});
    assert.equal(fetch.mock.lastCall?.[0].pathname, `/suggest/bot/${verb}`);
    const reply = mock.editReply.mock.calls[0][0];
    assert.deepEqual(reply.allowedMentions, {parse: []});
    assert.ok(reply.content.includes(verb === 'invite' ? `#invite=${invite}` : 'CoreScope/issues/77'));
  }
});

test('same guild is required, roles are optional, and bots cannot request invites', () => {
  assert.equal(suggestionAllowed('1', undefined, '1', [], false), true);
  assert.equal(suggestionAllowed('1', undefined, '2', [], false), false);
  assert.equal(suggestionAllowed('1', undefined, '1', [], true), false);
  assert.equal(suggestionAllowed('1', '9', '1', ['8'], false), false);
  assert.equal(suggestionAllowed('1', '9', '1', ['9'], false), true);
});

test('invite links put capability in fragment and cannot point to an injected URL', () => {
  const token = `${'a'.repeat(32)}.${'b'.repeat(64)}`;
  const url = new URL(makeSuggestionURL('https://suggest.example.org/', token));
  assert.equal(url.origin, 'https://suggest.example.org');
  assert.equal(url.search, '');
  assert.equal(url.hash, '#invite=' + token);
  assert.throws(() => makeSuggestionURL('https://suggest.example.org/', 'https://other.example/'));
});

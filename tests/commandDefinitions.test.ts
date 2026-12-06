import assert from "node:assert/strict";
import test from "node:test";
import { InteractionContextType } from "discord.js";
import { slashCommands } from "../src/discord/commandDefinitions.js";

function optionMaxLength(commandName: string, optionName: string) {
  const command = slashCommands.find((entry) => entry.name === commandName);
  const option = command?.options?.find((entry) => entry.name === optionName);
  return option?.max_length;
}

test("limits media command text inputs to practical lengths", () => {
  assert.equal(optionMaxLength("play", "query"), 500);
  assert.equal(optionMaxLength("search", "query"), 500);
  assert.equal(optionMaxLength("playlist", "url"), 500);
  assert.equal(optionMaxLength("spotify-playlist", "value"), 500);
  assert.equal(optionMaxLength("radio", "url"), 500);
  assert.equal(optionMaxLength("radio", "name"), 100);
});

test("registers every command for guild contexts only", () => {
  for (const command of slashCommands) {
    assert.deepEqual(
      command.contexts,
      [InteractionContextType.Guild],
      `${command.name} should not be available in DMs`
    );
  }
});

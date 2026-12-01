import { test } from "node:test";
import assert from "node:assert/strict";
import { applyWords, bingoColumn, collapseRepeats, formatBingoCalls, hintWords, lastLines, maskSwears, modelPrompt, styleCaption } from "../src/text.js";

test("bingo columns", () => {
  assert.equal(bingoColumn(1), "B");
  assert.equal(bingoColumn(15), "B");
  assert.equal(bingoColumn(16), "I");
  assert.equal(bingoColumn(45), "N");
  assert.equal(bingoColumn(60), "G");
  assert.equal(bingoColumn(75), "O");
  assert.equal(bingoColumn(0), null);
  assert.equal(bingoColumn(76), null);
});

test("calls are written the way a board shows them", () => {
  assert.equal(formatBingoCalls("Under the B, twelve. B twelve."), "Under the B-12. B-12.");
  assert.equal(formatBingoCalls("O seventy one"), "O-71");
  assert.equal(formatBingoCalls("O, seventy-one."), "O-71.");
  assert.equal(formatBingoCalls("N 34 and G55"), "N-34 and G-55");
  assert.equal(formatBingoCalls("I-19"), "I-19");
  assert.equal(formatBingoCalls("Under the I, nineteen."), "Under the I-19.");
});

test("the number decides the column when the letter was misheard", () => {
  assert.equal(formatBingoCalls("D12"), "B-12");
  assert.equal(formatBingoCalls("Under the D, twelve"), "Under the B-12");
  assert.equal(formatBingoCalls("G 12"), "B-12");
  assert.equal(formatBingoCalls("gee fifty five"), "G-55");
  assert.equal(formatBingoCalls("Under the end, 41."), "Under the N-41.");
  assert.equal(formatBingoCalls("Under the eye. 19."), "Under the I-19.");
  assert.equal(formatBingoCalls("Under the and 33"), "Under the N-33");
  assert.equal(formatBingoCalls("rock and 41 more"), "rock and 41 more");
  assert.equal(formatBingoCalls("an 8 ball"), "an 8 ball");
});

test("everyday numbers stay as they are", () => {
  assert.equal(formatBingoCalls("We have a bingo at table six!"), "We have a bingo at table six!");
  assert.equal(formatBingoCalls("they're two dollars each"), "they're two dollars each");
  assert.equal(formatBingoCalls("We'll be back in five minutes"), "We'll be back in five minutes");
  assert.equal(formatBingoCalls("we'll be 5 minutes"), "we'll be 5 minutes");
  assert.equal(formatBingoCalls("Oh, twenty people"), "Oh, twenty people");
  assert.equal(formatBingoCalls("Oh, 63."), "O-63.");
  assert.equal(formatBingoCalls("T 5"), "T 5");
  assert.equal(formatBingoCalls("I 100 percent agree"), "I 100 percent agree");
});

test("swearing is masked, first letter kept", () => {
  assert.equal(maskSwears("Oh shit, that's a fucking bingo"), "Oh s***, that's a f****** bingo");
  assert.equal(maskSwears("Scunthorpe and class"), "Scunthorpe and class");
  assert.equal(maskSwears("DAMN"), "D***");
});

test("the venue's words keep their spelling", () => {
  assert.deepEqual(hintWords("Sarah, Kava Kai; blackout\n x, "), ["Sarah", "Kava Kai", "blackout"]);
  assert.equal(applyWords("welcome to kava kai, sarah", ["Kava Kai", "Sarah"]), "welcome to Kava Kai, Sarah");
  assert.equal(applyWords("kava-kai", ["Kava Kai"]), "Kava Kai");
  assert.equal(applyWords("sarahs", ["Sarah"]), "sarahs");
});

test("styleCaption puts it together and drops whisper's filler", () => {
  const style = { bingo: true, family: true, words: ["Sarah"] };
  assert.equal(styleCaption("  Congratulations,   sarah. B twelve, damn it ", style), "Congratulations, Sarah. B-12, d*** it");
  assert.equal(styleCaption("Thank you.", style), "");
  assert.equal(styleCaption("[BLANK_AUDIO]", style), "");
  assert.equal(styleCaption("B twelve", { bingo: false, family: false, words: [] }), "B twelve");
});

test("model prompt", () => {
  assert.match(modelPrompt("Sarah, Kava Kai", true), /^Bingo night\..*Sarah, Kava Kai\.$/);
  assert.equal(modelPrompt("", false), "");
});

test("captions roll: the last lines that fit", () => {
  assert.deepEqual(lastLines("one two three four five six", 9, 2), ["four five", "six"]);
  assert.deepEqual(lastLines("supercalifragilistic", 5, 2), ["super"]);
  assert.deepEqual(lastLines("", 10, 2), []);
});

test("a stuck model's repeats are cut back to two", () => {
  assert.equal(collapseRepeats("N-34, N-34, N-34, N-34, N-34, N-34,"), "N-34, N-34.");
  assert.equal(collapseRepeats("B-12. B-12."), "B-12. B-12.");
  assert.equal(collapseRepeats("we will we will we will rock you"), "we will we will rock you");
  assert.equal(collapseRepeats("no no no"), "no no");
  assert.equal(collapseRepeats("a b c d"), "a b c d");
});

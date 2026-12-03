import assert from 'node:assert/strict';
import {buildDeck} from '../engine/deck';
import {createPlayer} from '../engine/state';
import {SimulationGame} from './game';
import {banditChooseActivation} from './bandit';
import {makeRng, withRng} from './rng';

const cards = buildDeck();
function defense(hp: number, magic: number, board: string[], hits: number[], pierce = 0) {
  const me = createPlayer('me', hp), foe = createPlayer('foe', 1);
  for (const [area, id] of board.entries()) {
    const card = cards.find(c => c.effectId === id)!;
    me.board[area].push(card);
    me.activeAreaEffects[area] = card;
  }
  me.magic = magic;
  foe.attackQueue[0] = hits.slice();
  foe.piercingQueue[1] = [pierce];
  return SimulationGame.forThinking({
    players: [me, foe], deck: [], market: [null,null,null], currentPlayerIndex: 0,
    currentPhaseIndex: 3, diceResults: [], firstPlayerFirstTurn: false, buyDeckDrawCount: 0,
  });
}

function trial(game: SimulationGame, stop = false) {
  return withRng(makeRng(13), () => {
    const copy = game.cloneForRollout();
    copy.finishTurnForRollout(stop, 3);
    return copy;
  });
}
const barrier = defense(1, 3, ['barrier'], [1]);
assert.equal(trial(barrier).players[0].hp, 1);
assert.ok(trial(barrier, true).players[0].hp <= 0);
assert.equal(barrier.players[0].magic, 3);
assert.ok(trial(defense(1, 2, ['barrier'], [1])).players[0].hp <= 0);
assert.equal(trial(defense(1, 4, ['shield'], [2])).players[0].hp, 1);
assert.equal(trial(defense(1, 6, ['dodge','barrier'], [7,3])).players[0].hp, 1);
assert.ok(trial(defense(1, 6, ['barrier','mirage'], [1])).players[0].hp <= 0);
assert.ok(trial(defense(3, 8, ['contract','barrier'], [2], 3)).players[0].hp <= 0);
assert.equal(trial(defense(4, 0, ['contract'], [8])).players[0].hp, 1);
assert.equal(trial(defense(1, 5, ['shield','barrier','soul_snatch'], [1])).winner, 0);
const alreadyUsed = defense(1, 3, ['barrier'], [1]);
alreadyUsed.players[0].barrierUsedIndices = [0];
assert.ok(trial(alreadyUsed).players[0].hp <= 0);
const immune = defense(1, 3, ['barrier'], [1]);
immune.firstPlayerFirstTurn = true;
assert.equal(trial(immune).players[0].magic, 3);

// The 3 magic can pay for either life drain now or doubling an 8-point hit later.
const attackWindow = defense(4, 3, ['soul_snatch', 'flare'], []);
attackWindow.players[0].currentAttacks = [[8], [], []];
attackWindow.players[1].hp = 12;
function pick(game: SimulationGame, phase: number, seed = 71) {
  game.currentPhaseIndex = phase;
  return withRng(makeRng(seed), () => banditChooseActivation(game, phase));
}
assert.equal(pick(attackWindow, 4), 'STOP');
assert.deepEqual(pick(attackWindow, 5), {effectId: 'flare', areaIdx: 1});
attackWindow.players[1].hp = 1;
assert.deepEqual(pick(attackWindow, 4), {effectId: 'soul_snatch', areaIdx: 0});
attackWindow.players[1].hp = 12;

const canDodge = SimulationGame.forThinking(attackWindow);
const foe = canDodge.players[1];
for (const [area, effect] of ['dodge','diversion'].entries()) {
  const card = cards.find(c => c.effectId === effect)!;
  foe.board[area].push(card); foe.activeAreaEffects[area] = card;
}
assert.deepEqual(pick(canDodge, 4), {effectId: 'soul_snatch', areaIdx: 0});
assert.equal(withRng(makeRng(11), () => canDodge.cloneForRollout().trialThroughEnemyDefense(
  'STOP', {effectId: 'flare', areaIdx: 1}, 31)), 'alive');

const danger = defense(1, 3, ['barrier','flare'], [1]);
danger.players[0].currentAttacks = [[8], [], []];
danger.players[1].hp = 12;
assert.deepEqual(pick(danger, 3), {effectId: 'barrier', areaIdx: 0});
const mirage = cards.find(c => c.effectId === 'mirage')!;
danger.players[1].board[0].push(mirage);
danger.players[1].activeAreaEffects[0] = mirage;
assert.equal(pick(danger, 3), 'STOP');

attackWindow.currentPhaseIndex = 4;
const hidden = SimulationGame.forThinking(attackWindow);
hidden.deck = cards.filter(c => ['shield','contract','gale'].includes(c.effectId));
hidden.players[1].hand = [hidden.deck.pop()!];
const permuted = SimulationGame.forThinking(hidden);
[permuted.deck[0], permuted.players[1].hand[0]] = [permuted.players[1].hand[0], permuted.deck[0]];
const untouched = JSON.stringify(hidden);
for (const seed of [11, 29, 47]) assert.deepEqual(pick(hidden, 4, seed), pick(permuted, 4, seed));
assert.equal(JSON.stringify(hidden), untouched);

for (const phase of [1, 2]) {
  const roll = () => withRng(makeRng(27), () => {
    const game = defense(4, 0, ['fate','frost'], []);
    game.currentPhaseIndex = phase;
    game.diceResults = [3, 4, 5];
    game.players[0].gold = 99;
    game.applyFateTarget(0, [0,2]);
    assert.equal(game.players[0].gold === 99, phase === 1);
    if (phase === 1) game.applyFrostTarget(1, 1);
    return [game.diceResults, game.players[0]];
  });
  assert.deepEqual(roll(), roll());
}

const opening = withRng(makeRng(7), () => new SimulationGame(12, 0, 'prep', ['expert','expert']));
opening.currentPlayerIndex = 1;
const snapshot = JSON.stringify(opening.players);
const choose = (game: SimulationGame) => withRng(makeRng(19), () => game.choosePreparationPlay());
const choice = choose(opening);
assert.equal(JSON.stringify(opening.players), snapshot);
const swapped = SimulationGame.forThinking(opening);
const other = swapped.players[0].hand;
[other[0], swapped.deck[0]] = [swapped.deck[0], other[0]];
assert.deepEqual(choose(swapped), choice);
const chosenId = opening.players[1].hand[choice.handIdx].id;
withRng(makeRng(19), () => opening.run());
assert.equal(opening.players[1].board.flat().length, 1);
assert.equal(opening.players[1].board[choice.areaIdx][0].id, chosenId);
assert.equal(opening.players[1].cardsPlayedThisTurn, 0);
assert.equal(opening.currentPlayerIndex, 0);
console.log('Expert opening, targets and lethal defense checks passed');

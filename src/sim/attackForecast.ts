import {BASE_BARS} from '../basebars';
import {getActivationMagicCost} from '../engine/activations';
import {hasActiveEffect} from '../engine/deck';
import {lethalContractArea, resolveJudging} from '../engine/resolve';
import {createPlayer, type PlayerState} from '../engine/state';

// Twelve equally weighted (defense, mana) observations per public board profile.
// Sampled before active defense in 320 V2 self-play deals. Rows are grouped
// by printed defense, then mana (low, medium, high, or visible Diversion).
const REPLIES: readonly (readonly [number, number])[][] = [
    [[0,0],[0,1],[0,4],[1,0],[1,0],[1,1],[2,0],[2,0],[1,3],[3,0],[2,1],[2,2]],
    [[0,0],[0,2],[0,3],[1,0],[1,1],[0,5],[2,0],[1,2],[1,3],[2,1],[2,2],[2,3]],
    [[0,1],[0,3],[0,4],[1,0],[1,2],[0,7],[1,3],[1,5],[1,7],[2,2],[2,3],[2,6]],
    [[0,3],[0,5],[0,5],[1,2],[1,5],[0,7],[1,5],[1,5],[1,7],[2,1],[2,5],[4,5]],
    [[1,0],[1,1],[0,3],[2,0],[2,1],[1,5],[3,0],[3,1],[3,2],[4,0],[5,0],[4,2]],
    [[1,0],[0,2],[0,5],[2,0],[1,2],[1,4],[3,0],[2,2],[2,3],[3,1],[3,2],[4,3]],
    [[0,2],[1,3],[0,6],[2,2],[1,4],[1,6],[3,2],[2,4],[2,6],[8,2],[3,5],[3,9]],
    [[0,3],[1,4],[0,5],[2,1],[2,3],[1,5],[2,3],[2,5],[2,5],[7,3],[3,5],[5,5]],
    [[2,0],[0,4],[1,5],[3,0],[3,1],[3,4],[4,0],[4,1],[4,5],[5,0],[6,0],[5,4]],
    [[3,0],[1,2],[1,4],[3,1],[3,2],[3,4],[4,0],[4,1],[4,3],[5,1],[4,4],[6,6]],
    [[2,2],[2,4],[2,6],[3,2],[3,5],[2,9],[5,1],[4,4],[4,8],[6,3],[5,5],[7,9]],
    [[2,3],[0,5],[1,5],[3,2],[3,4],[3,5],[4,1],[3,5],[4,5],[5,4],[6,5],[4,8]],
];

const dodgeCost = getActivationMagicCost('dodge');
const barrierCost = getActivationMagicCost('barrier');
const shieldCost = getActivationMagicCost('shield');
const drainCost = getActivationMagicCost('soul_snatch');

type Reply = readonly [defense: number, mana: number, weight?: number, breakthroughMagic?: number];
const rollsByCount: {dice: number[]; weight: number}[][] = Array.from({length: 6}, () => []);
function countRolls(dice: number[], first: number, weight: number) {
    rollsByCount[dice.length].push({dice, weight});
    if (dice.length === 5) return;
    for (let face = first; face <= 6; face++) {
        const copies = dice.filter(f => f === face).length + 1;
        countRolls([...dice, face], face, weight * (dice.length + 1) / copies);
    }
}
countRolls([], 1, 1);

// With an empty hand the defender rolls five dice on this exact board. When
// no effect changes the dice, all 252 unordered rolls can be priced once.
const endgames = new Map<string, Reply[]>();
function publicDiceReplies(p: PlayerState, seat: 0 | 1, tops: (string | undefined)[], diceCount: number) {
    const key = [diceCount, seat, p.hp <= 3, tops.join(','), ...p.board.map(zone => zone.map(c => c.effectId).join(','))].join('|');
    const cached = endgames.get(key);
    if (cached) return cached;
    const copy = createPlayer('', p.hp);
    copy.board = p.board;
    copy.activeAreaEffects = p.activeAreaEffects;
    const counts = new Map<string, [number, number, number, number]>();
    for (const {dice, weight} of rollsByCount[diceCount]) {
        resolveJudging(copy, seat, dice);
        const bonus = copy.turnBaseStats.magic.reduce((a, b) => a + b, 0);
        const id = [copy.defense, copy.magic, bonus].join(',');
        const entry = counts.get(id);
        if (entry) entry[2] += weight;
        else counts.set(id, [copy.defense, copy.magic, weight, bonus]);
    }
    const replies = [...counts.values()];
    if (endgames.size >= 64) endgames.clear();
    endgames.set(key, replies);
    return replies;
}

// 出牌已定且沒有改骰／複製時，枚舉骰面與合法防守花費。疾閃有時要閃小段才能觸發突破。
export function fixedCrisisOdds(p: PlayerState, foe: PlayerState, seat: 0 | 1, diceCount: number) {
    const tops = p.activeAreaEffects.map(c => c?.effectId);
    const locked = tops.includes('mirage') || hasActiveEffect(foe, 'mirage');
    const dodge = !locked && tops.includes('dodge'), barrier = !locked && tops.includes('barrier');
    const shield = !locked && tops.includes('shield'), drain = !locked && tops.includes('soul_snatch');
    const breakthrough = p.hp > 3 && tops.includes('breakthrough'), contract = lethalContractArea(p) >= 0;
    const hits = foe.attackQueue.flat().filter(hit => hit > 0);
    const pierce = foe.piercingQueue.flat().reduce((sum, hit) => sum + hit, 0);
    let survived = 0, won = 0;
    for (const [base, mana, weight = 1, bonus = 0] of publicDiceReplies(p, seat, tops, diceCount)) {
        let live = false, kill = false;
        for (let skip = -1; skip < (dodge && mana >= dodgeCost ? hits.length : 0); skip++) {
            const afterDodge = mana - (skip < 0 ? 0 : dodgeCost);
            for (let wall = 0; wall <= Number(barrier && afterDodge >= barrierCost); wall++) {
                const available = afterDodge - wall * barrierCost;
                const shields = shield ? Math.floor(available / shieldCost) : 0;
                for (let uses = 0; uses <= shields; uses++) {
                    const defense = base + 3 * wall + uses;
                    let hp = p.hp - pierce;
                    for (let i = 0; i < hits.length; i++) if (i !== skip) hp -= Math.max(0, hits[i] - defense);
                    if (hp <= 0 && !contract) continue;
                    live = true;
                    const remaining = available - uses * shieldCost + (breakthrough && hp <= 3 ? bonus : 0);
                    if (drain && remaining >= drainCost * foe.hp) kill = true;
                    // 更多護盾只會耗魔、提高血量，無法多觸發一次突破。
                    break;
                }
            }
        }
        if (live) survived += weight;
        if (kill) won += weight;
    }
    return {live: survived / 6 ** diceCount, kill: won / 6 ** diceCount};
}

export function readDefense(p: PlayerState, seat: 0 | 1) {
    let defense = 0, mana = 0;
    for (const card of [...BASE_BARS[seat], ...p.board.flat()]) {
        for (const face of [card.left, card.right]) {
            if (face.type === 'defense') defense += face.value;
            if (face.type === 'magic') mana += face.value;
        }
    }
    // A copied effect expires at the start of its owner's next turn.
    const tops = p.activeAreaEffects.map(card => card?.effectId);
    const manaGroup = tops.includes('diversion') ? 3 : Math.min(2, Math.floor(mana / 2));
    const useDice = p.hand.length === 0 && tops.some(t => t === 'dodge' || t === 'shield' || t === 'barrier')
        && !tops.some(t => t && ['illusion', 'lucky', 'fate', 'frost', 'magic_luck'].includes(t));
    const replies: readonly Reply[] = useDice ? publicDiceReplies(p, seat, tops, 5)
        : REPLIES[4 * Math.min(2, Math.floor(defense / 2)) + manaGroup];
    return {
        replies, weight: useDice ? 6 ** 5 : replies.length,
        dodge: tops.includes('dodge'), barrier: tops.includes('barrier'), shield: tops.includes('shield'),
        mirage: tops.includes('mirage'),
    };
}

// Conditional on the visible Breakthrough and Soul Snatch staying uncovered.
// A held hand can play one to three cards. Average the legal roll counts
// equally without inspecting card identities or the opponent's future dice.
export function forecastDrainExchange(attacker: PlayerState, defender: PlayerState, seat: 0 | 1) {
    const tops = defender.activeAreaEffects.map(c => c?.effectId);
    const contract = defender.hp >= 4 && tops.includes('contract');
    const dodge = tops.includes('dodge'), barrier = tops.includes('barrier'), shield = tops.includes('shield');
    const normals = attacker.attackQueue.flat().filter(v => v > 0).sort((a,b) => b-a);
    const piercing = attacker.piercingQueue.flat().reduce((a,b) => a+b, 0);
    const hand = defender.hand.length;
    const minDice = hand ? 5 - Math.min(3, hand) : 5, maxDice = hand ? 4 : 5;
    let score = 0;
    for (let count = minDice; count <= maxDice; count++) {
        let total = 0;
        for (const [base, mana, weight = 1, bonus = 0] of publicDiceReplies(defender, seat, tops, count)) {
            // Only one of the three areas can contain another defensive skill.
            const cost = dodge ? dodgeCost : barrier ? barrierCost : shieldCost;
            const maxUses = shield ? Math.floor(mana / cost) : Number((barrier || (dodge && normals.length > 0)) && mana >= cost);
            let worst = 1;
            for (let uses = 0; uses <= maxUses && worst > -1; uses++) {
                const defense = base + (barrier ? 3 * uses : shield ? uses : 0);
                let remaining = defender.hp - piercing;
                for (let i = dodge ? uses : 0; i < normals.length; i++) remaining -= Math.max(0, normals[i] - defense);
                if (remaining <= 0 && !contract) continue;
                const after = mana - cost * uses + (remaining <= 3 ? bonus : 0);
                worst = Math.min(worst, after >= drainCost * attacker.hp ? -1 : 0);
            }
            total += worst * weight;
        }
        score += total / 6 ** count;
    }
    return score / (maxDice - minDice + 1);
}

export function forecastDamage(attacker: PlayerState, defender: ReturnType<typeof readDefense>) {
    const hits = attacker.attackQueue.flat().filter(v => v > 0);
    const pierce = attacker.piercingQueue.flat().reduce((sum, hit) => sum + hit, 0);
    if (!hits.length) return pierce;
    const locked = defender.mirage || hasActiveEffect(attacker, 'mirage');
    const canDodge = defender.dodge && !locked;
    if (canDodge) hits.sort((a, b) => b - a);
    let sum = 0;
    for (const [base, available, weight = 1] of defender.replies) {
        let best = Infinity;
        const maxDodge = Number(canDodge && available >= dodgeCost);
        for (let skipped = 0; skipped <= maxDodge; skipped++) {
            let mana = locked ? 0 : available - skipped * dodgeCost;
            let defense = base;
            if (defender.barrier && mana >= barrierCost) {
                defense += 3;
                mana -= barrierCost;
            }
            if (defender.shield) defense += Math.floor(mana / shieldCost);
            let damage = 0;
            for (let i = skipped; i < hits.length; i++) damage += Math.max(0, hits[i] - defense);
            best = Math.min(best, damage);
        }
        sum += best * weight;
    }
    return pierce + sum / defender.weight;
}

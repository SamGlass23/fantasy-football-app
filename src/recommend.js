// Recommendation engine: optimal lineup, start/sit, waiver pickups, trade ideas, positional grades.
// Pure functions only — everything is passed in, which keeps this easy to test.
import { OUT_STATUSES, round1 } from './util.js';

export const SLOT_ELIGIBLE = {
  QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], K: ['K'], DEF: ['DEF'],
  WRRB_FLEX: ['WR', 'RB'], REC_FLEX: ['WR', 'TE'], FLEX: ['RB', 'WR', 'TE'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
};
export const SLOT_LABEL = { WRRB_FLEX: 'W/R', REC_FLEX: 'W/T', FLEX: 'FLEX', SUPER_FLEX: 'SFLEX' };
// Fill the most restrictive slots first so flex spots get whoever is left over.
const SLOT_ORDER = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF', 'WRRB_FLEX', 'REC_FLEX', 'FLEX', 'SUPER_FLEX'];
export const DEFAULT_SLOTS = { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, K: 1, DEF: 1 };
export const DEFAULT_BENCH = 6;

export function isOut(p) {
  return Boolean(p && OUT_STATUSES.has(p.injury));
}

/** Weekly points we expect a player to score (0 if ruled out). */
export function weekScore(p) {
  return !p || isOut(p) || p.bye ? 0 : p.projection || 0;
}

/**
 * Rest-of-season style value used for trades and depth: mixes this week's projection with the
 * season per-game projection, and discounts players on IR/out.
 */
export function tradeValue(p) {
  if (!p) return 0;
  const perGame = p.seasonProjection != null ? p.seasonProjection / 17 : p.projection || 0;
  const week = p.projection || 0;
  const base = 0.6 * perGame + 0.4 * week;
  if (p.injury === 'IR' || p.injury === 'PUP') return 0.5 * 0.6 * perGame;
  if (isOut(p)) return 0.85 * 0.6 * perGame;
  return base;
}

export function expandSlots(slots) {
  const out = [];
  for (const slot of SLOT_ORDER) for (let i = 0; i < (slots[slot] || 0); i++) out.push(slot);
  return out;
}

/** Greedy optimal lineup. Returns { starters: [{slot, id, score}], bench: [id], total }. */
export function optimalLineup(ids, slots, players, scoreFn = weekScore) {
  const pool = ids
    .map((id) => players[id])
    .filter(Boolean)
    .map((p) => ({ id: p.id, pos: p.pos, score: scoreFn(p) }))
    .sort((a, b) => b.score - a.score);
  const used = new Set();
  const starters = [];
  let total = 0;
  for (const slot of expandSlots(slots)) {
    const eligible = SLOT_ELIGIBLE[slot];
    const pick = pool.find((p) => !used.has(p.id) && eligible.includes(p.pos));
    if (pick) {
      used.add(pick.id);
      total += pick.score;
      starters.push({ slot, id: pick.id, score: round1(pick.score) });
    } else {
      starters.push({ slot, id: null, score: 0 });
    }
  }
  const bench = pool.filter((p) => !used.has(p.id)).map((p) => p.id);
  return { starters, bench, total: round1(total) };
}

/** Compare the lineup the manager currently has set with the optimal one. */
export function startSitAdvice(team, players) {
  const advice = [];
  const optimal = optimalLineup(team.playerIds, team.rosterSlots, players);
  const optimalIds = new Set(optimal.starters.map((s) => s.id).filter(Boolean));

  for (const s of optimal.starters) {
    const p = players[s.id];
    if (!s.id) advice.push({ type: 'empty', text: `No eligible player for your ${SLOT_LABEL[s.slot] || s.slot} slot — grab one off waivers.` });
    else if (p.bye) advice.push({ type: 'injury', playerId: p.id, text: `${p.name} is on bye — you have no one better to start here, so look at waivers.` });
    else if (p.confidence === 'low' && p.projection > 0) {
      advice.push({ type: 'risk', playerId: p.id, text: `${p.name}'s projections disagree across sites (spread ${p.spread} pts). Check news before kickoff.` });
    }
  }

  if (Array.isArray(team.starterIds) && team.starterIds.length) {
    const current = new Set(team.starterIds);
    const shouldStart = [...optimalIds].filter((id) => !current.has(id));
    const shouldSit = team.starterIds.filter((id) => players[id] && !optimalIds.has(id));
    // Pair them up so each suggestion reads "start A over B": same position first, then
    // flex-compatible positions (RB/WR/TE), then whatever is left.
    shouldStart.sort((a, b) => weekScore(players[b]) - weekScore(players[a]));
    const sitPool = [...shouldSit].sort((a, b) => weekScore(players[a]) - weekScore(players[b]));
    const FLEXY = ['RB', 'WR', 'TE'];
    const takeSit = (pred) => {
      const i = sitPool.findIndex((id) => pred(players[id]));
      return i === -1 ? null : players[sitPool.splice(i, 1)[0]];
    };
    const swaps = [];
    for (const id of shouldStart) {
      const inP = players[id];
      const outP = takeSit((p) => p.pos === inP.pos) || (FLEXY.includes(inP.pos) ? takeSit((p) => FLEXY.includes(p.pos)) : null) || takeSit(() => true);
      const gain = round1(weekScore(inP) - (outP ? weekScore(outP) : 0));
      swaps.push({
        type: 'swap',
        playerId: inP.id,
        gain,
        text: outP
          ? `Start ${inP.name} (${weekScore(inP)}) over ${outP.name} (${weekScore(outP)}${isOut(outP) ? `, ${outP.injury}` : outP.bye ? ', bye' : ''})${gain > 0 ? `: +${gain} pts` : ' to fill the lineup correctly'}`
          : `Start ${inP.name} (${weekScore(inP)}) in an open slot`,
      });
    }
    advice.unshift(...swaps);
  } else {
    for (const id of team.playerIds) {
      const p = players[id];
      if (p && isOut(p) && !optimalIds.has(id)) advice.push({ type: 'injury', playerId: id, text: `${p.name} is ${p.injury} — keep this player on your bench.` });
    }
  }
  return { optimal, advice };
}

/** Replacement level per position: the value of the best player who would not start in a typical league. */
export function replacementLevels(allPlayers, slots, teamsInLeague = 12) {
  const starters = { QB: 0, RB: 0, WR: 0, TE: 0, K: 0, DEF: 0 };
  for (const [slot, n] of Object.entries(slots)) {
    const elig = SLOT_ELIGIBLE[slot] || [];
    for (const pos of elig) starters[pos] += n / elig.length;
  }
  const levels = {};
  for (const pos of Object.keys(starters)) {
    const vals = allPlayers.filter((p) => p.pos === pos).map(tradeValue).sort((a, b) => b - a);
    const idx = Math.min(vals.length - 1, Math.max(0, Math.round(starters[pos] * teamsInLeague)));
    levels[pos] = vals.length ? vals[idx] : 0;
  }
  return levels;
}

export function vorp(p, levels) {
  return tradeValue(p) - (levels[p.pos] || 0);
}

/**
 * Waiver pickups: for each available player, find the best drop and measure how much the
 * weekly lineup (and roster depth) improves.
 */
export function waiverRecommendations(team, players, availableIds, { limit = 8 } = {}) {
  const roster = team.playerIds.filter((id) => players[id]);
  const usedPositions = new Set(Object.keys(team.rosterSlots).flatMap((s) => SLOT_ELIGIBLE[s] || []));
  const rosterLimit = expandSlots(team.rosterSlots).length + (team.benchSize ?? DEFAULT_BENCH);
  const current = optimalLineup(roster, team.rosterSlots, players);
  const starterIds = new Set(current.starters.map((s) => s.id));

  // Only look at the top of the pool at each position — no one needs the 90th-ranked WR.
  const byPos = {};
  for (const id of availableIds) {
    const p = players[id];
    if (!p || !usedPositions.has(p.pos) || isOut(p) || !p.hasProjection) continue;
    (byPos[p.pos] ||= []).push(p);
  }
  const candidates = new Set();
  for (const list of Object.values(byPos)) {
    [...list].sort((a, b) => weekScore(b) - weekScore(a)).slice(0, 25).forEach((p) => candidates.add(p));
    [...list].sort((a, b) => tradeValue(b) - tradeValue(a)).slice(0, 25).forEach((p) => candidates.add(p));
  }

  const drops = roster.length < rosterLimit ? [null] : roster.filter((id) => !starterIds.has(id));
  if (drops.length === 0) drops.push(...roster); // tiny rosters: everyone is a starter

  const recs = [];
  for (const c of candidates) {
    let best = null;
    for (const dropId of drops) {
      const next = roster.filter((id) => id !== dropId).concat(c.id);
      const lineup = optimalLineup(next, team.rosterSlots, players);
      const weeklyGain = lineup.total - current.total;
      // With an open roster spot nothing is lost, but a depth player is only worth a fraction
      // of a starter, so discount the value rather than counting all of it as a gain.
      const valueGain = dropId ? tradeValue(c) - tradeValue(players[dropId]) : 0.3 * tradeValue(c);
      const score = weeklyGain + 0.5 * Math.max(0, valueGain);
      if (!best || score > best.score) best = { dropId, weeklyGain, valueGain, score };
    }
    if (!best) continue;
    if (best.weeklyGain < 0.3 && best.valueGain < 1.5) continue;
    const drop = best.dropId ? players[best.dropId] : null;
    const why = [];
    if (best.weeklyGain >= 0.3) why.push(`adds ${round1(best.weeklyGain)} projected pts to this week's lineup`);
    if (!drop) why.push(`fills an open roster spot with ${best.weeklyGain >= 0.3 ? 'a starter' : `useful ${c.pos} depth`}`);
    else if (best.valueGain >= 1.5) why.push(`better rest-of-season value than ${drop.name} (+${round1(best.valueGain)}/game)`);
    if (drop && isOut(drop)) why.push(`${drop.name} is ${drop.injury}`);
    recs.push({
      addId: c.id,
      dropId: best.dropId,
      weeklyGain: round1(best.weeklyGain),
      valueGain: round1(best.valueGain),
      score: best.score,
      reason: `${c.name} ${why.join('; ')}.`,
    });
  }
  recs.sort((a, b) => b.score - a.score);

  // Keep the list varied: at most 3 suggestions per position and each drop used at most twice.
  const perPos = {};
  const perDrop = {};
  const out = [];
  for (const r of recs) {
    const pos = players[r.addId].pos;
    if ((perPos[pos] || 0) >= 3 || (r.dropId && (perDrop[r.dropId] || 0) >= 2)) continue;
    perPos[pos] = (perPos[pos] || 0) + 1;
    if (r.dropId) perDrop[r.dropId] = (perDrop[r.dropId] || 0) + 1;
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

function lineupValue(ids, slots, players) {
  return optimalLineup(ids, slots, players, tradeValue).total;
}

function giveSets(roster, players) {
  const ids = roster.filter((id) => players[id]);
  const sets = ids.map((id) => [id]);
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) sets.push([ids[i], ids[j]]);
  return sets;
}

/**
 * Trade ideas. In a linked league we simulate swaps with every other team and keep trades that
 * help us without hurting them much (so they might say yes). For manual teams there are no
 * opponents to simulate, so we look for fair value swaps against the whole player pool.
 */
export function tradeRecommendations(team, players, { otherTeams = null, market = [], levels, limit = 6 } = {}) {
  const mine = team.playerIds.filter((id) => players[id]);
  const slots = team.rosterSlots;
  const myBefore = lineupValue(mine, slots, players);
  // Kickers and defenses are streamed off waivers, not traded.
  const tradable = (id) => players[id] && !['K', 'DEF'].includes(players[id].pos);
  const sets = giveSets(mine.filter(tradable), players);
  const ideas = [];

  const consider = (give, get, partner, theirGain) => {
    const myAfter = lineupValue(mine.filter((id) => !give.includes(id)).concat(get), slots, players);
    const myGain = myAfter - myBefore;
    if (myGain < 0.8) return;
    const giveV = give.reduce((s, id) => s + Math.max(0, vorp(players[id], levels)), 0);
    const getV = get.reduce((s, id) => s + Math.max(0, vorp(players[id], levels)), 0);
    // Fairness: what we give should be worth close to what we get, or the other side won't bite.
    if (giveV < getV * 0.85) return;
    if (!partner && giveV > getV * 1.5 + 1) return; // don't overpay in manual mode
    ideas.push({
      give,
      get,
      partner,
      myGain: round1(myGain),
      theirGain: theirGain == null ? null : round1(theirGain),
      score: myGain + (theirGain == null ? 0 : 0.5 * Math.min(theirGain, myGain)) - 0.1 * Math.abs(giveV - getV),
    });
  };

  if (otherTeams && otherTeams.length) {
    for (const t of otherTeams) {
      const theirs = t.playerIds.filter((id) => players[id]);
      const theirBefore = lineupValue(theirs, slots, players);
      for (const getId of theirs) {
        if (!tradable(getId) || tradeValue(players[getId]) < 3) continue;
        for (const give of sets) {
          const theirAfter = lineupValue(theirs.filter((id) => id !== getId).concat(give), slots, players);
          const theirGain = theirAfter - theirBefore;
          if (theirGain < -0.5) continue;
          consider(give, [getId], { id: t.id, name: t.name }, theirGain);
        }
      }
    }
  } else {
    const pool = market.filter((p) => !mine.includes(p.id) && tradable(p.id)).sort((a, b) => tradeValue(b) - tradeValue(a)).slice(0, 150);
    for (const target of pool) for (const give of sets) consider(give, [target.id], null, null);
  }

  ideas.sort((a, b) => b.score - a.score);
  const seenGet = new Set();
  const seenGive = {};
  const out = [];
  for (const idea of ideas) {
    const key = idea.get.join();
    if (seenGet.has(key) || idea.give.some((id) => (seenGive[id] || 0) >= 2)) continue;
    seenGet.add(key);
    idea.give.forEach((id) => (seenGive[id] = (seenGive[id] || 0) + 1));
    const giveNames = idea.give.map((id) => players[id].name).join(' + ');
    const getNames = idea.get.map((id) => players[id].name).join(' + ');
    idea.reason = idea.partner
      ? `Trade ${giveNames} to ${idea.partner.name} for ${getNames}. Your lineup value +${idea.myGain}/wk${idea.theirGain >= 0.5 ? `, and theirs improves too (+${idea.theirGain}), so they have a reason to accept` : idea.theirGain >= 0 ? ", and it doesn't weaken their lineup" : ', with only a small hit to theirs'}.`
      : `Target ${getNames} with ${giveNames} — similar trade value, and your lineup value improves +${idea.myGain}/wk.`;
    delete idea.score;
    out.push(idea);
    if (out.length >= limit) break;
  }
  return out;
}

/** Grade each starting position against the rest of the league (or a typical 12-team league). */
export function positionGrades(team, players, { otherTeams = null, allPlayers = [] } = {}) {
  const mine = optimalLineup(team.playerIds, team.rosterSlots, players).starters;
  const sumByPos = (starters) => {
    const out = {};
    for (const s of starters) if (s.id) out[players[s.id].pos] = (out[players[s.id].pos] || 0) + s.score;
    return out;
  };
  const myPos = sumByPos(mine);
  const positions = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].filter((pos) => Object.keys(team.rosterSlots).some((s) => (SLOT_ELIGIBLE[s] || []).includes(pos)));
  const grades = {};

  if (otherTeams && otherTeams.length) {
    const all = [myPos, ...otherTeams.map((t) => sumByPos(optimalLineup(t.playerIds, team.rosterSlots, players).starters))];
    for (const pos of positions) {
      const vals = all.map((x) => x[pos] || 0);
      const rank = vals.filter((v) => v > (myPos[pos] || 0)).length + 1;
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      grades[pos] = { points: round1(myPos[pos] || 0), leagueAvg: round1(avg), rank, of: vals.length, grade: gradeFor(rank / vals.length) };
    }
  } else {
    for (const pos of positions) {
      const count = mine.filter((s) => s.id && players[s.id].pos === pos).length || 1;
      const top = allPlayers.filter((p) => p.pos === pos).map(weekScore).sort((a, b) => b - a).slice(0, 12 * count);
      const avg = top.length ? (top.reduce((a, b) => a + b, 0) / top.length) * count : 0;
      const ratio = avg ? (myPos[pos] || 0) / avg : 1;
      grades[pos] = { points: round1(myPos[pos] || 0), leagueAvg: round1(avg), grade: ratio >= 1.15 ? 'A' : ratio >= 1.0 ? 'B' : ratio >= 0.85 ? 'C' : ratio >= 0.7 ? 'D' : 'F' };
    }
  }
  return grades;
}

function gradeFor(pct) {
  return pct <= 0.2 ? 'A' : pct <= 0.4 ? 'B' : pct <= 0.6 ? 'C' : pct <= 0.8 ? 'D' : 'F';
}

/**
 * Camel Up (2nd Edition) — Zero-Dependency Multiplayer Game Server (v3)
 * Works locally and over Cloudflare Quick Tunnels (trycloudflare.com)
 * Includes full pre/post movement step data for sequential dice + slow camel animations.
 * Run: node server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

// ============================================================================
// CONSTANTS & GAME DEFINITIONS
// ============================================================================
const RACING_CAMELS = ['blue', 'green', 'yellow', 'red', 'purple'];
const CRAZY_CAMELS = ['black', 'white'];
const LEG_TICKET_VALUES = [5, 3, 2, 2];
const OVERALL_PAYOUTS = [8, 5, 3, 2, 1];
const BOT_NAMES = [
  'Pharaoh AI', 'Sphinx Bot', 'Oasis Bot', 'Mirage AI',
  'Dune Bot', 'Scarab AI', 'Nile Bot', 'Pyramida'
];
const AVATARS = ['🐫', '🏜️', '🏺', '🌴', '☀️', '🧭', '👑', '💎', '🦂', '⛺'];

function fmtPts(n) {
  const abs = Math.abs(n);
  return `${n} ${abs === 1 ? 'Point' : 'Points'}`;
}

function capWord(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function ordinal(n) {
  if (n === 1) return '1st';
  if (n === 2) return '2nd';
  if (n === 3) return '3rd';
  return `${n}th`;
}

const rooms = new Map();

// ============================================================================
// UTILITY HELPERS
// ============================================================================
function randomId(len = 8) {
  return crypto.randomBytes(Math.ceil(len / 2)).toString('hex').slice(0, len);
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function roll1to3() {
  return Math.floor(Math.random() * 3) + 1;
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function deepCloneTrack(track) {
  const copy = {};
  for (let i = 1; i <= 16; i++) {
    copy[i] = track[i] ? [...track[i]] : [];
  }
  return copy;
}

function cloneSpectatorTiles(tiles) {
  const copy = {};
  for (const [k, v] of Object.entries(tiles || {})) {
    copy[k] = { ...v };
  }
  return copy;
}

function findCamel(track, color) {
  for (let s = 1; s <= 16; s++) {
    const stack = track[s];
    const idx = stack.indexOf(color);
    if (idx !== -1) return { space: s, index: idx };
  }
  return null;
}

function getRacingRankings(track) {
  // Ordered from 1st place (furthest space, highest in stack) to 5th place
  const ranked = [];
  for (let s = 16; s >= 1; s--) {
    const stack = track[s] || [];
    for (let i = stack.length - 1; i >= 0; i--) {
      if (RACING_CAMELS.includes(stack[i])) {
        ranked.push({ color: stack[i], space: s, height: i });
      }
    }
  }
  return ranked;
}

// ============================================================================
// CORE 2ND EDITION MOVEMENT & RULES ENGINE
// ============================================================================
function resolveGreyDieCamel(track, rolledColor) {
  const bPos = findCamel(track, 'black');
  const wPos = findCamel(track, 'white');
  if (!bPos || !wPos) return rolledColor;

  // Rule 1: If one crazy camel sits DIRECTLY on top of the other, move the top one.
  if (bPos.space === wPos.space) {
    const diff = bPos.index - wPos.index;
    if (diff === 1) return 'black';
    if (diff === -1) return 'white';
  }

  // Rule 2: If only ONE crazy camel carries any racing camel(s) above it, move that one.
  const isCarryingRacing = (pos) => {
    const stack = track[pos.space];
    for (let i = pos.index + 1; i < stack.length; i++) {
      if (RACING_CAMELS.includes(stack[i])) return true;
    }
    return false;
  };

  const bCarrying = isCarryingRacing(bPos);
  const wCarrying = isCarryingRacing(wPos);

  if (bCarrying && !wCarrying) return 'black';
  if (wCarrying && !bCarrying) return 'white';

  return rolledColor;
}

/**
 * Pure simulation helper for moving a camel on a given track + spectatorTiles map.
 * Mutates `track` in-place. Returns full movement & step-by-step animation metadata.
 */
function simulateMove(track, spectatorTiles, dieColor, steps, greyColor = null) {
  let movingColor = dieColor;
  let greyException = null;

  if (dieColor === 'grey') {
    const target = greyColor || (Math.random() < 0.5 ? 'black' : 'white');
    const resolved = resolveGreyDieCamel(track, target);
    if (resolved !== target) {
      greyException = `Grey die showed ${target} ${steps}, but 2nd Ed. rule moved ${resolved} instead!`;
    }
    movingColor = resolved;
  }

  const isCrazy = CRAZY_CAMELS.includes(movingColor);
  const pos = findCamel(track, movingColor);
  if (!pos) return { movingColor, steps, finished: false, stepPath: [] };

  const fromSpace = pos.space;
  // Remove moving camel AND every camel stacked above it (bottom-to-top order preserved)
  const movingUnit = track[fromSpace].splice(pos.index);

  const stepPath = [];
  let landingSpace = fromSpace;
  let targetSpace = fromSpace;
  let bounceSpace = null;
  let bounceUnderneath = false;
  let finished = false;
  let triggeredTile = null;

  if (!isCrazy) {
    // Racing camel moves clockwise (+1 per step)
    for (let i = 1; i <= steps; i++) {
      const nextSp = fromSpace + i;
      if (nextSp > 16) {
        stepPath.push(17);
        landingSpace = 17;
        finished = true;
        break;
      }
      stepPath.push(nextSp);
      landingSpace = nextSp;
    }

    if (finished) {
      track[16].push(...movingUnit);
      return {
        movingColor,
        isCrazy,
        fromSpace,
        landingSpace: 17,
        bounceSpace: null,
        bounceUnderneath: false,
        toSpace: 17,
        steps,
        stepPath,
        movingUnit,
        finished: true,
        triggeredTile: null,
        greyException,
        winningUnit: movingUnit
      };
    }

    // Check spectator tile on landingSpace
    targetSpace = landingSpace;
    const tile = spectatorTiles[landingSpace];
    if (tile) {
      triggeredTile = { ...tile, space: landingSpace };
      if (tile.side === 'cheer') {
        targetSpace = landingSpace + 1;
        bounceSpace = targetSpace > 16 ? 17 : targetSpace;
        bounceUnderneath = false;
        if (targetSpace > 16) {
          finished = true;
          track[16].push(...movingUnit);
          return {
            movingColor,
            isCrazy,
            fromSpace,
            landingSpace,
            bounceSpace: 17,
            bounceUnderneath: false,
            toSpace: 17,
            steps,
            stepPath,
            movingUnit,
            finished: true,
            triggeredTile,
            greyException,
            winningUnit: movingUnit
          };
        }
        // Cheering (+1): lands ON TOP preserving movingUnit order
        track[targetSpace].push(...movingUnit);
      } else {
        // Booing (-1): moves 1 space back and slides UNDERNEATH preserving movingUnit order
        targetSpace = Math.max(1, landingSpace - 1);
        bounceSpace = targetSpace;
        bounceUnderneath = true;
        track[targetSpace].unshift(...movingUnit);
      }
    } else {
      // Normal landing: ON TOP preserving movingUnit order
      track[targetSpace].push(...movingUnit);
    }
  } else {
    // Crazy camel moves counterclockwise (-1 per step, wrapping 1 -> 16)
    for (let i = 1; i <= steps; i++) {
      const nextSp = ((fromSpace - i - 1) % 16 + 16) % 16 + 1;
      stepPath.push(nextSp);
      landingSpace = nextSp;
    }

    targetSpace = landingSpace;
    const tile = spectatorTiles[landingSpace];
    if (tile) {
      triggeredTile = { ...tile, space: landingSpace };
      if (tile.side === 'cheer') {
        // Cheering pushes crazy camel 1 extra step in ITS direction (counterclockwise: -1) ON TOP
        targetSpace = ((landingSpace - 1 - 1) % 16 + 16) % 16 + 1;
        bounceSpace = targetSpace;
        bounceUnderneath = false;
        track[targetSpace].push(...movingUnit);
      } else {
        // Booing pushes crazy camel 1 step opposite its direction (clockwise: +1) UNDERNEATH
        targetSpace = (landingSpace % 16) + 1;
        bounceSpace = targetSpace;
        bounceUnderneath = true;
        track[targetSpace].unshift(...movingUnit);
      }
    } else {
      track[targetSpace].push(...movingUnit);
    }
  }

  return {
    movingColor,
    isCrazy,
    fromSpace,
    landingSpace,
    bounceSpace,
    bounceUnderneath,
    toSpace: targetSpace,
    steps,
    stepPath,
    movingUnit,
    finished,
    triggeredTile,
    greyException
  };
}

/**
 * Startup invariant verification for 2nd Edition stacking order rules.
 */
function verifyStackingInvariants() {
  const emptyTrack = () => {
    const t = {};
    for (let i = 1; i <= 16; i++) t[i] = [];
    return t;
  };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // 1. Normal move onto existing stack lands ON TOP preserving bottom-to-top order
  let t = emptyTrack();
  t[2] = ['blue', 'red', 'green']; // red carries green
  t[4] = ['yellow'];
  simulateMove(t, {}, 'red', 2);
  if (!eq(t[2], ['blue']) || !eq(t[4], ['yellow', 'red', 'green'])) {
    throw new Error('Stacking invariant failed: normal move onto stack');
  }

  // 2. Cheering (+1) tile lands ON TOP of next space preserving order
  t = emptyTrack();
  t[3] = ['red', 'purple'];
  t[6] = ['yellow', 'blue'];
  simulateMove(t, { 5: { playerId: 'p1', side: 'cheer' } }, 'red', 2);
  if (!eq(t[6], ['yellow', 'blue', 'red', 'purple'])) {
    throw new Error('Stacking invariant failed: cheering tile onto stack');
  }

  // 3. Booing (-1) tile bounces back UNDERNEATH left-behind camel WITHOUT inverting sub-stack
  t = emptyTrack();
  t[4] = ['yellow', 'red', 'blue']; // red+blue move 1 onto boo tile at 5 -> bounce back under yellow!
  simulateMove(t, { 5: { playerId: 'p1', side: 'boo' } }, 'red', 1);
  if (!eq(t[4], ['red', 'blue', 'yellow'])) {
    throw new Error('Stacking invariant failed: booing tile bounce underneath');
  }

  // 4. Crazy camel Cheering (+1 counterclockwise on top) & Booing (-1 clockwise underneath)
  t = emptyTrack();
  t[10] = ['black', 'green'];
  t[7] = ['yellow'];
  simulateMove(t, { 8: { playerId: 'p1', side: 'cheer' } }, 'grey', 2, 'black');
  if (!eq(t[7], ['yellow', 'black', 'green'])) {
    throw new Error('Stacking invariant failed: crazy camel cheer');
  }

  t = emptyTrack();
  t[10] = ['white', 'purple'];
  t[9] = ['blue'];
  simulateMove(t, { 8: { playerId: 'p1', side: 'boo' } }, 'grey', 2, 'white');
  if (!eq(t[9], ['white', 'purple', 'blue'])) {
    throw new Error('Stacking invariant failed: crazy camel boo');
  }
}

function getValidSpectatorSpaces(track, spectatorTiles, movingPlayerId) {
  const valid = [];
  for (let s = 2; s <= 16; s++) {
    if (track[s] && track[s].length > 0) continue;
    const existing = spectatorTiles[s];
    if (existing && existing.playerId !== movingPlayerId) continue;
    const left = s > 2 ? spectatorTiles[s - 1] : null;
    const right = s < 16 ? spectatorTiles[s + 1] : null;
    if (left && left.playerId !== movingPlayerId) continue;
    if (right && right.playerId !== movingPlayerId) continue;
    valid.push(s);
  }
  return valid;
}

// ============================================================================
// ROOM & GAME STATE LIFECYCLE
// ============================================================================
function createRoom(hostName, avatar) {
  const roomId = generateRoomCode();
  const hostId = randomId(12);
  const now = Date.now();

  const room = {
    id: roomId,
    hostId,
    createdAt: now,
    updatedAt: now,
    version: 1,
    phase: 'lobby', // 'lobby' | 'playing' | 'finished'
    showBotThinking: true,
    nextGameStarterIdx: 0,
    players: [
      {
        id: hostId,
        name: hostName.trim().slice(0, 20) || 'Player 1',
        avatar: avatar || AVATARS[0],
        isBot: false,
        difficulty: null,
        connected: true,
        lastSeenAt: now,
        disconnectTimer: null,
        money: 3,
        cumulativeTurnMs: 0,
        legTickets: [],
        pyramidTickets: 0,
        finishCards: [...RACING_CAMELS],
        spectatorTilePlaced: null,
        partnerId: null
      }
    ],
    game: null,
    botTimer: null,
    botThinking: null,
    sockets: new Set()
  };

  rooms.set(roomId, room);
  return { room, playerId: hostId };
}

function touchPlayerPresence(room, playerId) {
  if (!room || !playerId) return;
  const p = room.players.find(x => x.id === playerId && !x.isBot);
  if (!p) return;
  p.lastSeenAt = Date.now();
  if (p.disconnectTimer) {
    clearTimeout(p.disconnectTimer);
    p.disconnectTimer = null;
  }
  if (!p.connected) {
    p.connected = true;
    bumpRoom(room);
  }
}

function accruePlayerTurnTime(g, player, nextTurnDelayMs = 0) {
  const now = Date.now();
  if (g && g.turnStartedAt && now > g.turnStartedAt && player) {
    player.cumulativeTurnMs = (player.cumulativeTurnMs || 0) + (now - g.turnStartedAt);
  }
  if (g) {
    g.turnStartedAt = now + Math.max(0, nextTurnDelayMs);
  }
}

function initNewGame(room) {
  const track = {};
  for (let i = 1; i <= 16; i++) track[i] = [];

  for (const color of shuffle(RACING_CAMELS)) {
    track[roll1to3()].push(color);
  }
  for (const color of shuffle(CRAZY_CAMELS)) {
    const space = 17 - roll1to3(); // 1->16, 2->15, 3->14
    track[space].push(color);
  }

  for (const p of room.players) {
    p.money = 3;
    p.cumulativeTurnMs = 0;
    p.legTickets = [];
    p.pyramidTickets = 0;
    p.finishCards = [...RACING_CAMELS];
    p.spectatorTilePlaced = null;
    p.partnerId = null;
  }

  const legStacks = {};
  for (const c of RACING_CAMELS) {
    legStacks[c] = [...LEG_TICKET_VALUES];
  }

  const startIdx = (room.nextGameStarterIdx || 0) % room.players.length;
  room.nextGameStarterIdx = (startIdx + 1) % room.players.length;

  room.phase = 'playing';
  room.game = {
    legNumber: 1,
    turnNumber: 1,
    legStarterIdx: startIdx,
    turnIndex: startIdx,
    turnStartedAt: Date.now(),
    track,
    pyramidDice: [...RACING_CAMELS, 'grey'],
    rolledDice: [],
    spectatorTiles: {},
    legStacks,
    overallWinnerBets: [],
    overallLoserBets: [],
    partnershipsEnabled: room.players.length >= 6,
    lastEvent: 'The camels are at the starting line! Round 1 begins!',
    lastRoll: null,
    lastLegSummary: null,
    finalSummary: null,
    log: [
      {
        id: randomId(6),
        ts: Date.now(),
        text: `Race started with ${room.players.length} players${room.players.length >= 6 ? ' (Partnerships active!)' : ''}.`,
        type: 'system'
      }
    ]
  };

  addLog(room, `Round 1 begins! ${room.players[room.game.turnIndex].name} goes first.`, 'system');
  bumpRoom(room);
  scheduleBotTurnIfNeeded(room, 1400);
}

function addLog(room, text, type = 'action', thinking = null) {
  if (!room.game) return;
  room.game.log.unshift({
    id: randomId(6),
    ts: Date.now(),
    text,
    type,
    thinking
  });
  if (room.game.log.length > 60) {
    room.game.log.length = 60;
  }
}

function scoreLeg(room, isFinalRaceEnd = false, winningUnit = null) {
  const g = room.game;
  let rankings = getRacingRankings(g.track);

  if (isFinalRaceEnd && winningUnit) {
    const finishColors = winningUnit.filter(c => RACING_CAMELS.includes(c)).reverse();
    const rest = rankings.filter(r => !finishColors.includes(r.color));
    rankings = [
      ...finishColors.map((c, idx) => ({ color: c, space: 17, height: finishColors.length - idx })),
      ...rest
    ];
  }

  const rankOrder = rankings.map(r => r.color);
  const firstCamel = rankings[0].color;
  const secondCamel = rankings[1].color;
  const lastCamel = rankings[rankings.length - 1].color;

  const preLegHoldings = room.players.map(p => ({
    playerId: p.id,
    name: p.name,
    avatar: p.avatar,
    startScore: p.money,
    legTickets: p.legTickets.map(t => ({ ...t })),
    pyramidTickets: p.pyramidTickets,
    partnerId: p.partnerId
  }));

  const breakdown = [];
  const scoringSteps = [];

  for (const p of room.players) {
    let delta = 0;
    const notes = [];
    let runningScore = p.money;
    const prevMoney = p.money;

    // Sort tickets so winning (1st), runner-up (2nd) score before losses (-1), preserving exact floor-at-0 math
    const orderedTickets = [...p.legTickets].sort((a, b) => {
      const tier = c => (c === firstCamel ? 0 : c === secondCamel ? 1 : 2);
      return tier(a.camel) - tier(b.camel);
    });

    const positiveTickets = orderedTickets.filter(t => t.camel === firstCamel || t.camel === secondCamel);
    const losingTickets = orderedTickets.filter(t => t.camel !== firstCamel && t.camel !== secondCamel);

    for (const t of positiveTickets) {
      const isFirst = t.camel === firstCamel;
      const raw = isFirst ? t.value : 1;
      const scoreBefore = runningScore;
      runningScore = Math.max(0, runningScore + raw);
      delta += raw;
      notes.push(`+${raw} (${t.camel} ${isFirst ? '1st' : '2nd'})`);
      scoringSteps.push({
        id: randomId(6),
        kind: 'leg_ticket',
        playerId: p.id,
        playerName: p.name,
        ticketId: t.id,
        camel: t.camel,
        faceValue: t.value,
        placement: isFirst ? '1st' : '2nd',
        glow: isFirst ? 'gold' : 'grey',
        rawDelta: raw,
        appliedDelta: runningScore - scoreBefore,
        scoreBefore,
        scoreAfter: runningScore,
        label: isFirst
          ? `${p.name}'s ${t.value}-Point ${capWord(t.camel)} card finishes 1st! +${fmtPts(raw)}`
          : `${p.name}'s ${t.value}-Point ${capWord(t.camel)} card finishes 2nd! +1 Point`
      });
    }

    if (p.pyramidTickets > 0) {
      const raw = p.pyramidTickets;
      const scoreBefore = runningScore;
      runningScore = Math.max(0, runningScore + raw);
      delta += raw;
      notes.push(`+${raw} pyramid`);
      scoringSteps.push({
        id: randomId(6),
        kind: 'pyramid',
        playerId: p.id,
        playerName: p.name,
        count: p.pyramidTickets,
        glow: 'gold',
        rawDelta: raw,
        appliedDelta: runningScore - scoreBefore,
        scoreBefore,
        scoreAfter: runningScore,
        label: `${p.name} scores ${p.pyramidTickets} Pyramid Ticket${p.pyramidTickets > 1 ? 's' : ''}! +${fmtPts(raw)}`
      });
    }

    if (g.partnershipsEnabled && p.partnerId) {
      const partner = room.players.find(x => x.id === p.partnerId);
      if (partner && partner.legTickets.length > 0) {
        let bestGain = 0;
        let bestCamel = null;
        for (const t of partner.legTickets) {
          let val = 0;
          if (t.camel === firstCamel) val = t.value;
          else if (t.camel === secondCamel) val = 1;
          if (val > bestGain) {
            bestGain = val;
            bestCamel = t.camel;
          }
        }
        if (bestGain > 0) {
          const scoreBefore = runningScore;
          runningScore = Math.max(0, runningScore + bestGain);
          delta += bestGain;
          notes.push(`+${bestGain} partner (${partner.name}'s ${bestCamel})`);
          scoringSteps.push({
            id: randomId(6),
            kind: 'partner',
            playerId: p.id,
            playerName: p.name,
            partnerName: partner.name,
            camel: bestCamel,
            glow: 'gold',
            rawDelta: bestGain,
            appliedDelta: runningScore - scoreBefore,
            scoreBefore,
            scoreAfter: runningScore,
            label: `${p.name} Partnership Bonus (${partner.name}'s ${capWord(bestCamel)})! +${fmtPts(bestGain)}`
          });
        }
      }
    }

    for (const t of losingTickets) {
      const rankIdx = rankOrder.indexOf(t.camel);
      const placeStr = ordinal(rankIdx >= 0 ? rankIdx + 1 : 3);
      const raw = -1;
      const scoreBefore = runningScore;
      runningScore = Math.max(0, runningScore + raw);
      delta += raw;
      notes.push(`-1 (${t.camel})`);
      scoringSteps.push({
        id: randomId(6),
        kind: 'leg_ticket',
        playerId: p.id,
        playerName: p.name,
        ticketId: t.id,
        camel: t.camel,
        faceValue: t.value,
        placement: placeStr,
        glow: 'loss',
        rawDelta: raw,
        appliedDelta: runningScore - scoreBefore,
        scoreBefore,
        scoreAfter: runningScore,
        label: `${p.name}'s ${t.value}-Point ${capWord(t.camel)} card finishes ${placeStr} (-1 Point)`
      });
    }

    p.money = Math.max(0, prevMoney + delta);
    breakdown.push({
      playerId: p.id,
      name: p.name,
      avatar: p.avatar,
      prevMoney,
      delta: p.money - prevMoney,
      rawDelta: delta,
      newMoney: p.money,
      notes
    });
  }

  g.lastLegSummary = {
    id: randomId(8),
    legNumber: g.legNumber,
    isFinalLeg: isFinalRaceEnd,
    firstCamel,
    secondCamel,
    rankings: rankOrder,
    preLegHoldings,
    scoringSteps,
    breakdown
  };
  addLog(
    room,
    `Round ${g.legNumber} finished! 1st: ${firstCamel.toUpperCase()}, 2nd: ${secondCamel.toUpperCase()}.`,
    'leg'
  );

  for (const p of room.players) {
    p.legTickets = [];
    p.pyramidTickets = 0;
    p.spectatorTilePlaced = null;
    p.partnerId = null;
  }
  g.spectatorTiles = {};
  for (const c of RACING_CAMELS) {
    g.legStacks[c] = [...LEG_TICKET_VALUES];
  }
  g.pyramidDice = [...RACING_CAMELS, 'grey'];
  g.rolledDice = [];

  if (isFinalRaceEnd) {
    scoreOverallRace(room, firstCamel, lastCamel, rankOrder);
  } else {
    g.legNumber += 1;
    g.legStarterIdx = ((g.legStarterIdx ?? 0) + 1) % room.players.length;
    g.turnIndex = g.legStarterIdx;
    addLog(room, `Round ${g.legNumber} begins! ${room.players[g.turnIndex].name} goes first this round.`, 'system');
  }
}

function scoreOverallRace(room, winnerCamel, loserCamel, finalOrder) {
  const g = room.game;
  const preOverallScores = Object.fromEntries(room.players.map(p => [p.id, p.money]));
  const overallSteps = [];

  const evalPile = (pile, targetCamel, kindLabel, stepKind) => {
    let correctIdx = 0;
    const results = [];
    pile.forEach((bet, idx) => {
      const player = room.players.find(p => p.id === bet.playerId);
      let delta = 0;
      const correct = bet.camel === targetCamel;
      if (correct) {
        delta = OVERALL_PAYOUTS[Math.min(correctIdx, OVERALL_PAYOUTS.length - 1)];
        correctIdx++;
      } else {
        delta = -1;
      }
      const scoreBefore = player ? player.money : 0;
      if (player) {
        player.money = Math.max(0, player.money + delta);
      }
      const scoreAfter = player ? player.money : 0;
      const entry = {
        id: randomId(6),
        betOrder: idx + 1,
        playerId: bet.playerId,
        playerName: bet.playerName,
        camel: bet.camel,
        correct,
        delta,
        appliedDelta: scoreAfter - scoreBefore,
        scoreBefore,
        scoreAfter
      };
      results.push(entry);
      overallSteps.push({
        ...entry,
        kind: stepKind,
        glow: correct ? 'gold' : 'loss',
        label: correct
          ? `${kindLabel} #${idx + 1}: ${bet.playerName}'s ${capWord(bet.camel)} card is CORRECT! +${fmtPts(delta)}`
          : `${kindLabel} #${idx + 1}: ${bet.playerName}'s ${capWord(bet.camel)} card missed (-1 Point)`
      });
    });
    return results;
  };

  const winnerResults = evalPile(g.overallWinnerBets, winnerCamel, 'Overall Winner', 'overall_winner');
  const loserResults = evalPile(g.overallLoserBets, loserCamel, 'Overall Loser', 'overall_loser');

  const standings = [...room.players]
    .sort((a, b) => b.money - a.money)
    .map((p, idx) => ({
      rank: idx + 1,
      playerId: p.id,
      name: p.name,
      avatar: p.avatar,
      isBot: p.isBot,
      difficulty: p.difficulty,
      money: p.money
    }));

  g.finalSummary = {
    id: randomId(8),
    winnerCamel,
    loserCamel,
    finalOrder,
    preOverallScores,
    overallSteps,
    winnerResults,
    loserResults,
    standings,
    finalLegSummary: g.lastLegSummary
  };

  room.phase = 'finished';
  g.lastEvent = `RACE OVER! ${winnerCamel.toUpperCase()} won the race! ${standings[0].name} wins with ${fmtPts(standings[0].money)}!`;
  addLog(room, g.lastEvent, 'finish');
}

// ============================================================================
// PLAYER ACTIONS (SHARED BY HUMANS & BOTS)
// ============================================================================
function performGameAction(room, playerId, action, thinkingNote = null) {
  if (room.phase !== 'playing' || !room.game) {
    return { error: 'Game is not currently active.' };
  }
  const g = room.game;
  const currentPlayer = room.players[g.turnIndex];
  if (!currentPlayer || currentPlayer.id !== playerId) {
    return { error: 'It is not your turn.' };
  }

  let eventMsg = '';
  let botPaceDelay = 1650; // Smooth 0.5s pause + turn banner + thinking for non-roll turns

  switch (action.type) {
    case 'roll_pyramid': {
      if (g.pyramidDice.length <= 1) {
        return { error: 'No dice left to roll this leg.' };
      }
      const preTrack = deepCloneTrack(g.track);
      const preSpectatorTiles = cloneSpectatorTiles(g.spectatorTiles);
      const preRolledDice = g.rolledDice.map(d => ({ ...d }));

      const dieIdx = crypto.randomInt(0, g.pyramidDice.length);
      const dieColor = g.pyramidDice.splice(dieIdx, 1)[0];
      const steps = roll1to3();
      const greyFace = dieColor === 'grey' ? (crypto.randomInt(0, 2) === 0 ? 'black' : 'white') : null;

      currentPlayer.pyramidTickets += 1;
      const res = simulateMove(g.track, g.spectatorTiles, dieColor, steps, greyFace);
      const postMoveTrack = deepCloneTrack(g.track);

      let tileNote = '';
      if (res.triggeredTile) {
        const owner = room.players.find(p => p.id === res.triggeredTile.playerId);
        if (owner) owner.money += 1;
        tileNote = ` Landed on ${res.triggeredTile.playerName}'s ${res.triggeredTile.side === 'cheer' ? 'Cheering (+1)' : 'Booing (-1)'} tile (+1 Point to ${res.triggeredTile.playerName})!`;
      }

      const rolledEntry = {
        dieColor,
        movedCamel: res.movingColor,
        steps,
        greyFace
      };
      g.rolledDice.push(rolledEntry);
      const postRolledDice = g.rolledDice.map(d => ({ ...d }));
      const willEndLeg = res.finished || g.rolledDice.length >= 5;

      g.lastRoll = {
        id: randomId(8),
        ts: Date.now(),
        rollerId: currentPlayer.id,
        rollerName: currentPlayer.name,
        rollerAvatar: currentPlayer.avatar,
        dieColor,
        greyFace,
        movedCamel: res.movingColor,
        steps,
        isCrazy: res.isCrazy,
        fromSpace: res.fromSpace,
        landingSpace: res.landingSpace,
        bounceSpace: res.bounceSpace,
        bounceUnderneath: res.bounceUnderneath,
        toSpace: res.finished ? 17 : res.toSpace,
        stepPath: res.stepPath,
        movingUnit: [...res.movingUnit],
        finished: res.finished,
        wasLegEnd: willEndLeg,
        greyException: res.greyException || null,
        triggeredTile: res.triggeredTile
          ? {
              playerName: res.triggeredTile.playerName,
              avatar: res.triggeredTile.avatar,
              side: res.triggeredTile.side,
              space: res.triggeredTile.space
            }
          : null,
        legNumber: g.legNumber,
        preTrack,
        postMoveTrack,
        preSpectatorTiles,
        preRolledDice,
        postRolledDice
      };

      const dirText = res.isCrazy ? 'backwards ' : '';
      const unitText = res.movingUnit.length > 1 ? ` (carrying ${res.movingUnit.slice(1).join(', ')})` : '';
      const exText = res.greyException ? ` [${res.greyException}]` : '';
      eventMsg = `${currentPlayer.name} rolled ${dieColor === 'grey' ? `GREY (${greyFace} ${steps})` : `${dieColor.toUpperCase()} ${steps}`}: ${res.movingColor.toUpperCase()} moved ${dirText}to space ${res.finished ? 'FINISH!' : res.toSpace}${unitText}.${tileNote}${exText}`;

      addLog(room, eventMsg, 'roll', thinkingNote);
      g.lastEvent = eventMsg;

      // Pace the next bot turn so players watch the decelerating dice roll + slow hop-by-hop camel animation + 0.5s turn transition
      const hopsMs = (res.stepPath.length || steps) * 720 + (res.triggeredTile ? 1050 : 0);
      const rollVisualMs = 3650 + hopsMs;

      if (res.finished) {
        accruePlayerTurnTime(g, currentPlayer, 0);
        scoreLeg(room, true, res.winningUnit);
        g.turnNumber += 1;
        bumpRoom(room);
        return { ok: true };
      }

      g.turnIndex = (g.turnIndex + 1) % room.players.length;
      g.turnNumber += 1;

      if (g.rolledDice.length >= 5) {
        scoreLeg(room, false);
        const stepCount = g.lastLegSummary ? g.lastLegSummary.scoringSteps.length : 0;
        const scoreAnimMs = stepCount * 1450 + 2600;
        accruePlayerTurnTime(g, currentPlayer, rollVisualMs + scoreAnimMs);
        botPaceDelay = rollVisualMs + scoreAnimMs + 1600;
      } else {
        accruePlayerTurnTime(g, currentPlayer, rollVisualMs);
        botPaceDelay = rollVisualMs + 1450;
      }
      break;
    }

    case 'take_leg_ticket': {
      const camel = action.camel;
      if (!RACING_CAMELS.includes(camel)) return { error: 'Invalid racing camel.' };
      const stack = g.legStacks[camel];
      if (!stack || stack.length === 0) return { error: `No leg tickets left for ${camel}.` };
      accruePlayerTurnTime(g, currentPlayer, 0);
      const val = stack.shift();
      currentPlayer.legTickets.push({ id: randomId(6), camel, value: val });
      eventMsg = `${currentPlayer.name} grabbed the ${fmtPts(val)} round card for ${camel.toUpperCase()}.`;
      addLog(room, eventMsg, 'bet', thinkingNote);
      g.lastEvent = eventMsg;
      g.turnIndex = (g.turnIndex + 1) % room.players.length;
      g.turnNumber += 1;
      break;
    }

    case 'place_spectator': {
      const space = parseInt(action.space, 10);
      const side = action.side === 'boo' ? 'boo' : 'cheer';
      const valid = getValidSpectatorSpaces(g.track, g.spectatorTiles, currentPlayer.id);
      if (!valid.includes(space)) {
        return { error: `Space ${space} is not a valid spectator tile spot.` };
      }
      accruePlayerTurnTime(g, currentPlayer, 0);
      const wasMoved = !!currentPlayer.spectatorTilePlaced;
      if (wasMoved) {
        delete g.spectatorTiles[currentPlayer.spectatorTilePlaced.space];
      }
      g.spectatorTiles[space] = {
        playerId: currentPlayer.id,
        playerName: currentPlayer.name,
        avatar: currentPlayer.avatar,
        side
      };
      currentPlayer.spectatorTilePlaced = { space, side };
      eventMsg = `${currentPlayer.name} ${wasMoved ? 'moved' : 'placed'} their ${side === 'cheer' ? 'Cheering (+1)' : 'Booing (-1)'} tile on space ${space}.`;
      addLog(room, eventMsg, 'tile', thinkingNote);
      g.lastEvent = eventMsg;
      g.turnIndex = (g.turnIndex + 1) % room.players.length;
      g.turnNumber += 1;
      break;
    }

    case 'place_overall_bet': {
      const camel = action.camel;
      const target = action.target;
      if (!RACING_CAMELS.includes(camel)) return { error: 'Invalid camel.' };
      if (target !== 'winner' && target !== 'loser') return { error: 'Invalid overall bet target.' };
      const cardIdx = currentPlayer.finishCards.indexOf(camel);
      if (cardIdx === -1) return { error: 'You already used that camel finish card.' };

      accruePlayerTurnTime(g, currentPlayer, 0);
      currentPlayer.finishCards.splice(cardIdx, 1);
      const betObj = {
        playerId: currentPlayer.id,
        playerName: currentPlayer.name,
        camel
      };
      if (target === 'winner') g.overallWinnerBets.push(betObj);
      else g.overallLoserBets.push(betObj);

      eventMsg = `${currentPlayer.name} placed a secret Overall ${target === 'winner' ? 'WINNER' : 'LOSER'} bet!`;
      addLog(room, eventMsg, 'overall', thinkingNote);
      g.lastEvent = eventMsg;
      g.turnIndex = (g.turnIndex + 1) % room.players.length;
      g.turnNumber += 1;
      break;
    }

    case 'form_partnership': {
      if (!g.partnershipsEnabled) return { error: 'Partnerships are only active with 6+ players.' };
      if (currentPlayer.partnerId) return { error: 'You are already in a partnership this leg.' };
      const targetPlayer = room.players.find(p => p.id === action.partnerId);
      if (!targetPlayer || targetPlayer.id === currentPlayer.id) {
        return { error: 'Choose another player to partner with.' };
      }
      if (targetPlayer.partnerId) {
        return { error: `${targetPlayer.name} is already partnered this leg.` };
      }
      accruePlayerTurnTime(g, currentPlayer, 0);
      currentPlayer.partnerId = targetPlayer.id;
      targetPlayer.partnerId = currentPlayer.id;
      eventMsg = `${currentPlayer.name} & ${targetPlayer.name} formed a Leg Betting Partnership!`;
      addLog(room, eventMsg, 'partner', thinkingNote);
      g.lastEvent = eventMsg;
      g.turnIndex = (g.turnIndex + 1) % room.players.length;
      g.turnNumber += 1;
      break;
    }

    default:
      return { error: 'Unknown game action.' };
  }

  bumpRoom(room);
  scheduleBotTurnIfNeeded(room, botPaceDelay);
  return { ok: true };
}

// ============================================================================
// AI BOT ENGINE (EASY / MEDIUM / HARD MONTE CARLO EV)
// ============================================================================
function runMonteCarloLeg(g, iterations = 300) {
  const firstCounts = Object.fromEntries(RACING_CAMELS.map(c => [c, 0]));
  const secondCounts = Object.fromEntries(RACING_CAMELS.map(c => [c, 0]));
  const tileHitCounts = {};
  for (let s = 2; s <= 16; s++) tileHitCounts[s] = 0;

  const rollsLeft = Math.max(0, 5 - g.rolledDice.length);

  for (let iter = 0; iter < iterations; iter++) {
    const simTrack = deepCloneTrack(g.track);
    const remaining = shuffle(g.pyramidDice);
    let finished = false;
    let winningUnit = null;

    for (let r = 0; r < rollsLeft && r < remaining.length; r++) {
      const dieColor = remaining[r];
      const steps = roll1to3();
      const greyFace = dieColor === 'grey' ? (Math.random() < 0.5 ? 'black' : 'white') : null;

      const movingC = dieColor === 'grey' ? resolveGreyDieCamel(simTrack, greyFace) : dieColor;
      const pos = findCamel(simTrack, movingC);
      if (pos) {
        let landSpace;
        if (CRAZY_CAMELS.includes(movingC)) {
          landSpace = ((pos.space - steps - 1) % 16 + 16) % 16 + 1;
        } else {
          landSpace = pos.space + steps;
        }
        if (landSpace >= 2 && landSpace <= 16) {
          tileHitCounts[landSpace] += 1;
        }
      }

      const res = simulateMove(simTrack, g.spectatorTiles, dieColor, steps, greyFace);
      if (res.finished) {
        finished = true;
        winningUnit = res.winningUnit;
        break;
      }
    }

    let rankings = getRacingRankings(simTrack);
    if (finished && winningUnit) {
      const finishColors = winningUnit.filter(c => RACING_CAMELS.includes(c)).reverse();
      const rest = rankings.filter(r => !finishColors.includes(r.color));
      rankings = [
        ...finishColors.map(c => ({ color: c })),
        ...rest
      ];
    }
    firstCounts[rankings[0].color]++;
    secondCounts[rankings[1].color]++;
  }

  const firstProb = {};
  const secondProb = {};
  for (const c of RACING_CAMELS) {
    firstProb[c] = firstCounts[c] / iterations;
    secondProb[c] = secondCounts[c] / iterations;
  }
  const tileExpectedHits = {};
  for (let s = 2; s <= 16; s++) {
    tileExpectedHits[s] = tileHitCounts[s] / iterations;
  }

  return { firstProb, secondProb, tileExpectedHits };
}

function chooseBotMove(room, bot) {
  const g = room.game;
  const diff = bot.difficulty || 'medium';
  const rankings = getRacingRankings(g.track);
  const validSpaces = getValidSpectatorSpaces(g.track, g.spectatorTiles, bot.id);
  const rollsLeft = 5 - g.rolledDice.length;

  // ---------------- EASY BOT ----------------
  if (diff === 'easy') {
    const options = [];
    options.push({ action: { type: 'roll_pyramid' }, note: 'Easy 🌱: feels lucky rolling the pyramid' });
    for (const c of RACING_CAMELS) {
      if (g.legStacks[c].length > 0) {
        options.push({
          action: { type: 'take_leg_ticket', camel: c },
          note: `Easy 🌱: impulsive bet on ${c}`
        });
      }
    }
    if (!bot.spectatorTilePlaced && validSpaces.length > 0 && Math.random() < 0.3) {
      const sp = validSpaces[Math.floor(Math.random() * validSpaces.length)];
      const side = Math.random() < 0.5 ? 'cheer' : 'boo';
      options.push({
        action: { type: 'place_spectator', space: sp, side },
        note: `Easy 🌱: drops tile on space ${sp}`
      });
    }
    if (bot.finishCards.length > 0 && rankings[0].space >= 11 && Math.random() < 0.25) {
      const pick = bot.finishCards[Math.floor(Math.random() * bot.finishCards.length)];
      const target = Math.random() < 0.5 ? 'winner' : 'loser';
      options.push({
        action: { type: 'place_overall_bet', camel: pick, target },
        note: `Easy 🌱: wild guess on overall ${target}`
      });
    }
    if (Math.random() < 0.45) {
      return { action: { type: 'roll_pyramid' }, note: 'Easy 🌱: likes shaking the pyramid' };
    }
    return options[Math.floor(Math.random() * options.length)];
  }

  // ---------------- MEDIUM BOT ----------------
  if (diff === 'medium') {
    const leader = rankings[0];
    const trailer = rankings[rankings.length - 1];

    if (leader.space >= 12 && bot.finishCards.includes(leader.color) && g.overallWinnerBets.length < 4) {
      return {
        action: { type: 'place_overall_bet', camel: leader.color, target: 'winner' },
        note: `Medium 🎯: strong lead at space ${leader.space} → overall winner bet`
      };
    }
    if (leader.space >= 11 && (leader.space - trailer.space) >= 5 && bot.finishCards.includes(trailer.color) && g.overallLoserBets.length < 3) {
      return {
        action: { type: 'place_overall_bet', camel: trailer.color, target: 'loser' },
        note: `Medium 🎯: camel lagging ${leader.space - trailer.space} spaces behind → overall loser bet`
      };
    }

    let bestTicket = null;
    let bestScore = 1.05;
    for (let i = 0; i < Math.min(2, rankings.length); i++) {
      const c = rankings[i].color;
      if (g.legStacks[c].length === 0) continue;
      const topVal = g.legStacks[c][0];
      const dieStillIn = g.pyramidDice.includes(c);
      const posBonus = i === 0 ? (rollsLeft <= 2 ? 0.65 : 0.42) : 0.24;
      const p1 = Math.min(0.85, posBonus + (dieStillIn ? 0.14 : -0.05));
      const p2 = 0.25;
      const ev = p1 * topVal + p2 * 1 - (1 - p1 - p2) * 1;
      if (ev > bestScore) {
        bestScore = ev;
        bestTicket = { camel: c, ev, topVal };
      }
    }
    if (bestTicket) {
      return {
        action: { type: 'take_leg_ticket', camel: bestTicket.camel },
        note: `Medium 🎯: ${bestTicket.camel} ${bestTicket.topVal}-Point card (est. EV ${bestTicket.ev.toFixed(2)})`
      };
    }

    if (!bot.spectatorTilePlaced && validSpaces.length > 0 && rollsLeft >= 3) {
      let bestSp = null;
      let bestTraffic = 0;
      for (const sp of validSpaces) {
        let traffic = 0;
        for (let d = 1; d <= 3; d++) {
          if (sp - d >= 1) {
            const stack = g.track[sp - d];
            const unrolledRacing = stack.filter(c => RACING_CAMELS.includes(c) && g.pyramidDice.includes(c));
            if (unrolledRacing.length > 0) traffic += 1;
          }
        }
        if (traffic > bestTraffic) {
          bestTraffic = traffic;
          bestSp = sp;
        }
      }
      if (bestSp && bestTraffic >= 2) {
        const side = Math.random() < 0.6 ? 'cheer' : 'boo';
        return {
          action: { type: 'place_spectator', space: bestSp, side },
          note: `Medium 🎯: high traffic spot at space ${bestSp} (${bestTraffic} camels approaching)`
        };
      }
    }

    if (g.partnershipsEnabled && !bot.partnerId) {
      const avail = room.players.filter(p => p.id !== bot.id && !p.partnerId && p.legTickets.length > 0);
      if (avail.length > 0) {
        avail.sort((a, b) => b.legTickets.length - a.legTickets.length);
        return {
          action: { type: 'form_partnership', partnerId: avail[0].id },
          note: `Medium 🎯: partnering with ${avail[0].name} (${avail[0].legTickets.length} cards)`
        };
      }
    }

    return {
      action: { type: 'roll_pyramid' },
      note: `Medium 🎯: taking guaranteed +1 Point pyramid roll`
    };
  }

  // ---------------- HARD BOT (MONTE CARLO EV) ----------------
  const mc = runMonteCarloLeg(g, 300);
  const candidates = [];

  const rollEV = 1.0 + (rollsLeft === 1 ? 0.12 : 0);
  candidates.push({
    ev: rollEV,
    action: { type: 'roll_pyramid' },
    note: `Hard 🦈 MC: Pyramid roll EV +${rollEV.toFixed(2)} Point`
  });

  for (const c of RACING_CAMELS) {
    if (g.legStacks[c].length === 0) continue;
    const val = g.legStacks[c][0];
    const p1 = mc.firstProb[c];
    const p2 = mc.secondProb[c];
    const pLose = Math.max(0, 1 - p1 - p2);
    const ev = p1 * val + p2 * 1 - pLose * 1;
    candidates.push({
      ev,
      action: { type: 'take_leg_ticket', camel: c },
      note: `Hard 🦈 MC: ${c} ${val}-Point card — Win ${(p1 * 100).toFixed(0)}%, 2nd ${(p2 * 100).toFixed(0)}%, EV ${ev >= 0 ? '+' : ''}${ev.toFixed(2)}`
    });
  }

  if (validSpaces.length > 0 && rollsLeft >= 2) {
    let bestSpace = null;
    let bestHits = 0;
    for (const sp of validSpaces) {
      if (mc.tileExpectedHits[sp] > bestHits) {
        bestHits = mc.tileExpectedHits[sp];
        bestSpace = sp;
      }
    }
    const currentTileHits = bot.spectatorTilePlaced
      ? (mc.tileExpectedHits[bot.spectatorTilePlaced.space] || 0)
      : 0;
    const marginalGain = bestHits - currentTileHits;
    if (bestSpace && marginalGain > 0.85) {
      const botTicketColors = new Set(bot.legTickets.map(t => t.camel));
      let helpsMine = 0;
      let hurtsMine = 0;
      for (let d = 1; d <= 3; d++) {
        if (bestSpace - d >= 1) {
          for (const c of g.track[bestSpace - d]) {
            if (botTicketColors.has(c)) helpsMine++;
            else if (RACING_CAMELS.includes(c)) hurtsMine++;
          }
        }
      }
      const side = helpsMine >= hurtsMine ? 'cheer' : 'boo';
      candidates.push({
        ev: marginalGain * 1.05,
        action: { type: 'place_spectator', space: bestSpace, side },
        note: `Hard 🦈 MC: ${bot.spectatorTilePlaced ? 'move' : 'place'} ${side} tile on #${bestSpace} (expected ${bestHits.toFixed(2)} hits, EV +${marginalGain.toFixed(2)})`
      });
    }
  }

  const leader = rankings[0];
  const second = rankings[1];
  const trailer = rankings[rankings.length - 1];
  const fourth = rankings[rankings.length - 2];
  const leadGap = leader.space - second.space;
  const trailGap = fourth.space - trailer.space;

  if (bot.finishCards.includes(leader.color) && leader.space >= 10) {
    const winPayout = OVERALL_PAYOUTS[Math.min(g.overallWinnerBets.length, OVERALL_PAYOUTS.length - 1)];
    const estWinChance = Math.min(0.88, 0.25 + (leader.space - 9) * 0.08 + leadGap * 0.08 + mc.firstProb[leader.color] * 0.25);
    const ev = (estWinChance * winPayout - (1 - estWinChance) * 1) * 0.65;
    if (estWinChance >= 0.48) {
      candidates.push({
        ev,
        action: { type: 'place_overall_bet', camel: leader.color, target: 'winner' },
        note: `Hard 🦈 MC: secret Overall Winner bet (est. EV +${ev.toFixed(2)})`
      });
    }
  }

  if (bot.finishCards.includes(trailer.color) && leader.space >= 9 && trailGap >= 2) {
    const losePayout = OVERALL_PAYOUTS[Math.min(g.overallLoserBets.length, OVERALL_PAYOUTS.length - 1)];
    const estLoseChance = Math.min(0.85, 0.22 + (leader.space - 8) * 0.06 + trailGap * 0.11);
    const ev = (estLoseChance * losePayout - (1 - estLoseChance) * 1) * 0.65;
    if (estLoseChance >= 0.48) {
      candidates.push({
        ev,
        action: { type: 'place_overall_bet', camel: trailer.color, target: 'loser' },
        note: `Hard 🦈 MC: secret Overall Loser bet (est. EV +${ev.toFixed(2)})`
      });
    }
  }

  if (g.partnershipsEnabled && !bot.partnerId) {
    for (const p of room.players) {
      if (p.id === bot.id || p.partnerId || p.legTickets.length === 0) continue;
      let bestTicketEV = 0;
      for (const t of p.legTickets) {
        const gain = mc.firstProb[t.camel] * t.value + mc.secondProb[t.camel] * 1;
        if (gain > bestTicketEV) bestTicketEV = gain;
      }
      if (bestTicketEV > 1.2) {
        candidates.push({
          ev: bestTicketEV,
          action: { type: 'form_partnership', partnerId: p.id },
          note: `Hard 🦈 MC: partner w/ ${p.name} (est. bonus +${bestTicketEV.toFixed(2)} Points)`
        });
      }
    }
  }

  candidates.sort((a, b) => b.ev - a.ev);
  return { action: candidates[0].action, note: candidates[0].note };
}

function scheduleBotTurnIfNeeded(room, delayMs = 1500) {
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
  room.botThinking = null;

  if (room.phase !== 'playing' || !room.game) return;
  const current = room.players[room.game.turnIndex];
  if (!current || !current.isBot) return;

  room.botThinking = {
    playerId: current.id,
    name: current.name,
    difficulty: current.difficulty
  };
  broadcastRoom(room);

  const extraThink = current.difficulty === 'hard' ? 350 : 100;
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (room.phase !== 'playing' || !room.game) return;
    const nowCurrent = room.players[room.game.turnIndex];
    if (!nowCurrent || nowCurrent.id !== current.id) return;

    const decision = chooseBotMove(room, nowCurrent);
    room.botThinking = null;
    performGameAction(room, nowCurrent.id, decision.action, decision.note);
  }, delayMs + extraThink);
}

// ============================================================================
// PERSONALIZED STATE SERIALIZATION (KEEPS OVERALL BETS SECRET!)
// ============================================================================
function serializeRoomForPlayer(room, viewerId) {
  const viewer = room.players.find(p => p.id === viewerId) || null;
  const g = room.game;
  const now = Date.now();

  const playersPublic = room.players.map(p => ({
    id: p.id,
    name: p.name,
    avatar: p.avatar,
    isBot: p.isBot,
    difficulty: p.difficulty,
    connected: p.connected,
    money: p.money,
    cumulativeTurnMs: p.cumulativeTurnMs || 0,
    legTickets: p.legTickets,
    pyramidTickets: p.pyramidTickets,
    finishCardsCount: p.finishCards.length,
    spectatorTilePlaced: p.spectatorTilePlaced,
    partnerId: p.partnerId
  }));

  let gameView = null;
  if (g) {
    const myOverallBets = viewer ? [
      ...g.overallWinnerBets
        .filter(b => b.playerId === viewer.id)
        .map(b => ({ target: 'winner', camel: b.camel })),
      ...g.overallLoserBets
        .filter(b => b.playerId === viewer.id)
        .map(b => ({ target: 'loser', camel: b.camel }))
    ] : [];

    gameView = {
      legNumber: g.legNumber,
      turnNumber: g.turnNumber,
      turnIndex: g.turnIndex,
      currentPlayerId: room.players[g.turnIndex]?.id || null,
      turnElapsedMs: room.phase === 'playing' ? (now - (g.turnStartedAt || now)) : 0,
      track: g.track,
      pyramidRemainingCount: g.pyramidDice.length,
      pyramidRemainingColors: [...g.pyramidDice].sort(),
      rolledDice: g.rolledDice,
      spectatorTiles: g.spectatorTiles,
      legStacks: g.legStacks,
      overallWinnerCount: g.overallWinnerBets.length,
      overallLoserCount: g.overallLoserBets.length,
      myFinishCards: viewer ? viewer.finishCards : [],
      myOverallBets,
      validSpectatorSpaces: viewer && room.phase === 'playing'
        ? getValidSpectatorSpaces(g.track, g.spectatorTiles, viewer.id)
        : [],
      partnershipsEnabled: g.partnershipsEnabled,
      rankings: getRacingRankings(g.track),
      lastEvent: g.lastEvent,
      lastRoll: g.lastRoll,
      lastLegSummary: g.lastLegSummary,
      finalSummary: g.finalSummary,
      log: g.log.map(entry => ({
        id: entry.id,
        ts: entry.ts,
        text: entry.text,
        type: entry.type,
        thinking: room.showBotThinking ? entry.thinking : null
      }))
    };
  }

  return {
    roomId: room.id,
    version: room.version,
    phase: room.phase,
    hostId: room.hostId,
    showBotThinking: room.showBotThinking,
    you: viewer ? { id: viewer.id, name: viewer.name, isHost: viewer.id === room.hostId } : null,
    players: playersPublic,
    botThinking: room.botThinking,
    game: gameView
  };
}

// ============================================================================
// MINIMAL SPEC-COMPLIANT RFC 6455 WEBSOCKET SERVER (ZERO DEPENDENCIES)
// ============================================================================
const WS_GUID = '258EAFA5-E914-47CE-95DA-C5AB0DC85B11';

function wsEncodeFrame(payloadStr, opcode = 0x1) {
  const payload = Buffer.from(payloadStr, 'utf8');
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function wsSend(client, obj) {
  if (!client || client.closed || client.socket.destroyed) return;
  try {
    client.socket.write(wsEncodeFrame(JSON.stringify(obj), 0x1));
  } catch {
    client.closed = true;
  }
}

function wsSendPong(client, payloadBuf) {
  if (!client || client.closed || client.socket.destroyed) return;
  try {
    const header = Buffer.alloc(2);
    header[0] = 0x8A;
    header[1] = Math.min(125, payloadBuf.length);
    client.socket.write(Buffer.concat([header, payloadBuf.subarray(0, 125)]));
  } catch {
    client.closed = true;
  }
}

function wsSendPing(client) {
  if (!client || client.closed || client.socket.destroyed) return;
  try {
    client.socket.write(Buffer.from([0x89, 0x00]));
  } catch {
    client.closed = true;
  }
}

function broadcastRoom(room) {
  for (const client of room.sockets) {
    if (client.closed || client.socket.destroyed) {
      room.sockets.delete(client);
      continue;
    }
    wsSend(client, {
      type: 'state',
      state: serializeRoomForPlayer(room, client.playerId)
    });
  }
}

function bumpRoom(room) {
  room.version += 1;
  room.updatedAt = Date.now();
  broadcastRoom(room);
}

// ============================================================================
// HTTP SERVER + ROUTES
// ============================================================================
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 1e6) {
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const filePath = path.join(PUBLIC_DIR, 'index.html');
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(500);
        return res.end('Could not load index.html');
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(data);
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, activeRooms: rooms.size });
  }

  if (req.method === 'POST' && pathname === '/api/rooms') {
    try {
      const body = await readJsonBody(req);
      const name = (body.playerName || '').trim() || 'Player 1';
      const { room, playerId } = createRoom(name, body.avatar);
      return sendJson(res, 200, {
        roomId: room.id,
        playerId,
        state: serializeRoomForPlayer(room, playerId)
      });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  const match = pathname.match(/^\/api\/rooms\/([A-Za-z0-9_-]+)(?:\/([a-z]+))?$/);
  if (match) {
    const roomId = match[1].toUpperCase();
    const sub = match[2] || '';
    const room = rooms.get(roomId);
    if (!room) {
      return sendJson(res, 404, { error: `Room "${roomId}" not found.` });
    }

    if (req.method === 'GET' && sub === 'info') {
      const host = room.players.find(p => p.id === room.hostId);
      return sendJson(res, 200, {
        roomId: room.id,
        phase: room.phase,
        playerCount: room.players.length,
        maxPlayers: 8,
        hostName: host ? host.name : 'Host'
      });
    }

    if (req.method === 'GET' && sub === '') {
      const playerId = urlObj.searchParams.get('playerId') || '';
      if (playerId) touchPlayerPresence(room, playerId);
      const v = parseInt(urlObj.searchParams.get('v') || '0', 10);
      if (v && v === room.version) {
        res.writeHead(304);
        return res.end();
      }
      return sendJson(res, 200, serializeRoomForPlayer(room, playerId));
    }

    if (req.method === 'POST' && sub === 'join') {
      try {
        const body = await readJsonBody(req);
        if (body.playerId) {
          const existing = room.players.find(p => p.id === body.playerId);
          if (existing) {
            touchPlayerPresence(room, existing.id);
            return sendJson(res, 200, {
              roomId: room.id,
              playerId: existing.id,
              state: serializeRoomForPlayer(room, existing.id)
            });
          }
        }

        const name = (body.playerName || '').trim().slice(0, 20) || `Player ${room.players.length + 1}`;

        if (room.phase !== 'lobby') {
          return sendJson(res, 200, {
            roomId: room.id,
            playerId: 'spectator_' + randomId(6),
            spectator: true,
            state: serializeRoomForPlayer(room, null)
          });
        }

        if (room.players.length >= 8) {
          return sendJson(res, 400, { error: 'Room is full (8/8 players).' });
        }

        const usedAvatars = new Set(room.players.map(p => p.avatar));
        const fallbackAvatar = AVATARS.find(a => !usedAvatars.has(a)) || AVATARS[room.players.length % AVATARS.length];
        const playerId = randomId(12);

        room.players.push({
          id: playerId,
          name,
          avatar: body.avatar || fallbackAvatar,
          isBot: false,
          difficulty: null,
          connected: true,
          lastSeenAt: Date.now(),
          disconnectTimer: null,
          money: 3,
          cumulativeTurnMs: 0,
          legTickets: [],
          pyramidTickets: 0,
          finishCards: [...RACING_CAMELS],
          spectatorTilePlaced: null,
          partnerId: null
        });

        bumpRoom(room);
        return sendJson(res, 200, {
          roomId: room.id,
          playerId,
          state: serializeRoomForPlayer(room, playerId)
        });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    if (req.method === 'POST' && sub === 'action') {
      try {
        const body = await readJsonBody(req);
        const { playerId, action } = body;
        if (playerId) touchPlayerPresence(room, playerId);
        if (!action || !action.type) {
          return sendJson(res, 400, { error: 'Missing action.' });
        }

        if (action.type === 'add_bot') {
          if (playerId !== room.hostId) return sendJson(res, 403, { error: 'Only host can add bots.' });
          if (room.phase !== 'lobby') return sendJson(res, 400, { error: 'Game already started.' });
          if (room.players.length >= 8) return sendJson(res, 400, { error: 'Room is full (8 players max).' });

          const diff = ['easy', 'medium', 'hard'].includes(action.difficulty) ? action.difficulty : 'medium';
          const usedNames = new Set(room.players.map(p => p.name));
          const botName = BOT_NAMES.find(n => !usedNames.has(n)) || `Camel Bot ${room.players.length + 1}`;
          const botAvatar = diff === 'hard' ? '🦈' : diff === 'medium' ? '🎯' : '🌱';

          room.players.push({
            id: 'bot_' + randomId(8),
            name: botName,
            avatar: botAvatar,
            isBot: true,
            difficulty: diff,
            connected: true,
            money: 3,
            cumulativeTurnMs: 0,
            legTickets: [],
            pyramidTickets: 0,
            finishCards: [...RACING_CAMELS],
            spectatorTilePlaced: null,
            partnerId: null
          });
          bumpRoom(room);
          return sendJson(res, 200, { state: serializeRoomForPlayer(room, playerId) });
        }

        if (action.type === 'remove_bot') {
          if (playerId !== room.hostId) return sendJson(res, 403, { error: 'Only host can remove bots.' });
          if (room.phase !== 'lobby') return sendJson(res, 400, { error: 'Cannot remove players mid-game.' });
          room.players = room.players.filter(p => !(p.id === action.botId && p.isBot));
          bumpRoom(room);
          return sendJson(res, 200, { state: serializeRoomForPlayer(room, playerId) });
        }

        if (action.type === 'set_bot_difficulty') {
          if (playerId !== room.hostId) return sendJson(res, 403, { error: 'Only host can edit bots.' });
          const bot = room.players.find(p => p.id === action.botId && p.isBot);
          if (bot && ['easy', 'medium', 'hard'].includes(action.difficulty)) {
            bot.difficulty = action.difficulty;
            bot.avatar = bot.difficulty === 'hard' ? '🦈' : bot.difficulty === 'medium' ? '🎯' : '🌱';
            bumpRoom(room);
          }
          return sendJson(res, 200, { state: serializeRoomForPlayer(room, playerId) });
        }

        if (action.type === 'toggle_bot_log') {
          if (playerId !== room.hostId) return sendJson(res, 403, { error: 'Only host can toggle this.' });
          room.showBotThinking = !room.showBotThinking;
          bumpRoom(room);
          return sendJson(res, 200, { state: serializeRoomForPlayer(room, playerId) });
        }

        if (action.type === 'start_game' || action.type === 'rematch') {
          if (playerId !== room.hostId) return sendJson(res, 403, { error: 'Only host can start the race.' });
          if (room.players.length < 2) return sendJson(res, 400, { error: 'Need at least 2 players (add a bot or invite a friend!).' });
          initNewGame(room);
          return sendJson(res, 200, { state: serializeRoomForPlayer(room, playerId) });
        }

        const result = performGameAction(room, playerId, action);
        if (result.error) {
          return sendJson(res, 400, { error: result.error });
        }
        return sendJson(res, 200, { state: serializeRoomForPlayer(room, playerId) });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }
  }

  res.writeHead(404);
  res.end('Not found');
});

// ============================================================================
// WEBSOCKET UPGRADE HANDLER
// ============================================================================
server.on('upgrade', (req, socket) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (urlObj.pathname !== '/ws') {
    socket.destroy();
    return;
  }

  const roomId = (urlObj.searchParams.get('room') || '').toUpperCase();
  const playerId = urlObj.searchParams.get('playerId') || '';
  const room = rooms.get(roomId);
  const key = req.headers['sec-websocket-key'];

  if (!room || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }

  const acceptKey = crypto
    .createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
  );

  const client = {
    socket,
    playerId,
    roomId,
    closed: false,
    buffer: Buffer.alloc(0)
  };
  room.sockets.add(client);

  const player = room.players.find(p => p.id === playerId && !p.isBot);
  if (player) {
    player.lastSeenAt = Date.now();
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }
    if (!player.connected) {
      player.connected = true;
      bumpRoom(room);
    } else {
      wsSend(client, { type: 'state', state: serializeRoomForPlayer(room, playerId) });
    }
  } else {
    wsSend(client, { type: 'state', state: serializeRoomForPlayer(room, playerId) });
  }

  const pingInterval = setInterval(() => {
    if (client.closed || socket.destroyed) {
      clearInterval(pingInterval);
      return;
    }
    wsSendPing(client);
  }, 20000);

  socket.on('data', chunk => {
    if (player) player.lastSeenAt = Date.now();
    client.buffer = Buffer.concat([client.buffer, chunk]);
    while (client.buffer.length >= 2) {
      const byte0 = client.buffer[0];
      const byte1 = client.buffer[1];
      const opcode = byte0 & 0x0F;
      const masked = (byte1 & 0x80) !== 0;
      let payloadLen = byte1 & 0x7F;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.buffer.length < 4) break;
        payloadLen = client.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buffer.length < 10) break;
        payloadLen = Number(client.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskBytes = masked ? 4 : 0;
      if (client.buffer.length < offset + maskBytes + payloadLen) break;

      let payload = client.buffer.subarray(offset + maskBytes, offset + maskBytes + payloadLen);
      if (masked) {
        const maskKey = client.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ maskKey[i % 4];
        }
        payload = unmasked;
      }
      client.buffer = client.buffer.subarray(offset + maskBytes + payloadLen);

      if (opcode === 0x8) {
        client.closed = true;
        socket.end();
        break;
      } else if (opcode === 0x9) {
        wsSendPong(client, payload);
      } else if (opcode === 0x1) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.type === 'ping') {
            wsSend(client, { type: 'pong' });
          }
        } catch {}
      }
    }
  });

  const cleanup = () => {
    clearInterval(pingInterval);
    client.closed = true;
    room.sockets.delete(client);
    if (player) {
      if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
      player.disconnectTimer = setTimeout(() => {
        player.disconnectTimer = null;
        const stillOpen = [...room.sockets].some(c => c.playerId === playerId && !c.closed);
        const recentlySeen = (Date.now() - (player.lastSeenAt || 0)) < 10000;
        if (!stillOpen && !recentlySeen && player.connected) {
          player.connected = false;
          bumpRoom(room);
        }
      }, 12000);
    }
  };

  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

setInterval(() => {
  const cutoff = Date.now() - ROOM_TTL_MS;
  for (const [id, room] of rooms.entries()) {
    if (room.updatedAt < cutoff && room.sockets.size === 0) {
      if (room.botTimer) clearTimeout(room.botTimer);
      for (const p of room.players) {
        if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
      }
      rooms.delete(id);
    }
  }
}, 30 * 60 * 1000);

verifyStackingInvariants();

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('🐫 ======================================================');
  console.log(`🐫  Camel Up (2nd Edition) Server running on port ${PORT}`);
  console.log('🐫  2nd Ed. stacking invariants verified ✓');
  console.log(`🐫  Local URL:  http://localhost:${PORT}`);
  console.log('🐫 ------------------------------------------------------');
  console.log('🐫  To share a public Chrome link via Cloudflare Tunnel:');
  console.log(`🐫  cloudflared tunnel --url http://localhost:${PORT}`);
  console.log('🐫 ======================================================');
  console.log('');
});

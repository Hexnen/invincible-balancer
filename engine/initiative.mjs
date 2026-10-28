/* Initiative (book ch.4 "Rounds & Initiative"): ten cards numbered 1..10, every draw unique, lowest acts first.
   An order is an array of entries { card, members: [combatant], held, done, group, extra, challenge }.
   Pure functions over an rng; no knowledge of combat rules beyond ordering. */

/* a shuffled deck of cards 1..10 (Fisher-Yates) */
export function shuffledDeck(r) {
  const d = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = d[i]; d[i] = d[j]; d[j] = t;
  }
  return d;
}

/* Build the draw list. `draws` = [{ members, extra, challenge }] one per card to draw (speed N = N draws per combatant, NPC groups share one draw
   ch.4 "NPC Initiative"). `worst` = draws that were surprised (ch.4 "Surprise Attack"): they get the highest cards, randomly distributed, BEFORE
   the others draw. With more than ten draws a fresh deck is shuffled (cards stay unique within each deck). */
export function drawOrder(r, draws, worst = []) {
  const entries = [];
  let deck = shuffledDeck(r);
  const surprised = worst.length ? draws.filter((d) => worst.includes(d)) : [];
  const normal = surprised.length ? draws.filter((d) => !worst.includes(d)) : draws;
  if (surprised.length) {
    // the worst cards (10, 9, 8 ...) taken out of the deck, shuffled among the surprised
    const take = Math.min(surprised.length, 10);
    const high = [];
    for (let k = 0; k < take; k++) high.push(10 - k);
    deck = deck.filter((x) => !high.includes(x));
    for (let i = high.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = high[i]; high[i] = high[j]; high[j] = t; }
    surprised.forEach((d, i) => entries.push(mk(d, high[i] ?? 10)));
  }
  for (const d of normal) {
    if (deck.length === 0) deck = shuffledDeck(r);
    if (d.choose) {
      /* MOD-TALENTS: chooseInitiative (Fast Reflexes / Combat Veteran). choose({ draw(n) }) -> { card, returned[] }: cards not kept go back into the deck, which is reshuffled. */
      const take = (n) => { const out = []; for (let k = 0; k < n; k++) { if (deck.length === 0) deck = shuffledDeck(r); out.push(deck.pop()); } return out; };
      const res = d.choose({ draw: take });
      const back = (res.returned ?? []).filter((x) => !deck.includes(x));
      if (res.keptFromBefore) deck = deck.filter((x) => x !== res.card);
      if (back.length) { deck.push(...back); for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = deck[i]; deck[i] = deck[j]; deck[j] = t; } }
      entries.push(mk(d, res.card));
      continue;
    }
    entries.push(mk(d, deck.pop()));
  }
  return sortOrder(entries);
}

function mk(d, card) {
  return { card, members: d.members, held: false, done: false, extra: !!d.extra, challenge: !!d.challenge, group: d.group ?? null, seq: 0 };
}

/* sort by card; equal cards (several decks) keep draw order */
export function sortOrder(entries) {
  entries.forEach((e, i) => { e.seq = i; });
  return entries.sort((a, b) => a.card - b.card || a.seq - b.seq);
}

/* ch.4 "Holding Off": candidates are entries AFTER position i that did not themselves hold off earlier in the round (nobody who already acted).
   The partner cannot refuse. `held` = optional Set of members who already held off this round (whole people, so a speed-N character holds off once). */
export function holdOffCandidates(order, i, held = null) {
  const out = [];
  const me = order[i].members ?? [];
  for (let j = i + 1; j < order.length; j++) {
    const e = order[j];
    if (e.held || e.done) continue;
    if (held && (e.members ?? []).some((m) => held.has(m))) continue;       // "someone who themselves chose to hold off earlier in the round" (a person, not a card)
    if ((e.members ?? []).some((m) => me.includes(m))) continue;            // swapping with your own other turn changes nothing
    out.push(j);
  }
  return out;
}

/* swap cards (and places) of entry i and j; the initiator is marked as having held off (cannot hold off again, cannot be a partner) */
export function swapCards(order, i, j) {
  const a = order[i], b = order[j];
  const t = a.card; a.card = b.card; b.card = t;
  order[i] = b; order[j] = a;
  a.held = true;
  return order;
}

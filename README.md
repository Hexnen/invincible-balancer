# Moinen's Invincible - Encounter Balancer

[![Foundry VTT v14](https://img.shields.io/badge/Foundry_VTT-v14-f06a2f)](https://foundryvtt.com)
[![Latest release](https://img.shields.io/github/v/release/Hexnen/invincible-balancer?label=release)](https://github.com/Hexnen/invincible-balancer/releases/latest)

How hard is this fight, really? The Encounter Balancer reads the heroes and enemies on the scene, with their current
Health, Resolve and actions, and plays the fight out thousands of times under the Invincible rules. It tells you who
has the edge, by how much, and what to change to land the difficulty you want.

![The balancer window: a red-blue bar, the verdict, the hero win chance, expected rounds and Health lost](docs/images/rating.webp)
<sub>A rating: the heroes win 7% of the simulated fights, far below the Standard band, so the window says the enemies should crush this.</sub>

## Features

| | |
|---|---|
| **Reads the scene** | Heroes, enemies, minions and challenges from the tokens, grouped into zones |
| **Fast model, then simulation** | A quick estimate at once, then a Monte Carlo run of the real rules |
| **Verdict** | Hero win chance with its margin, expected rounds and Health lost on each side |
| **Per combatant** | Contribution, risk of being broken, MVP and weakest link |
| **Challenges** | How often each challenge is won or failed in the same fight |
| **Advice** | Ranked changes to the enemies, minions and challenges, with the win chance after each |
| **Mid-fight** | Re-rates a running fight from the current round and whoever acts next |
| **Copy report** | A plain-text summary for your notes |

## Advice

Pick a difficulty band (Easy, Standard, Hard or Deadly) in the window's settings. The advisor searches for changes
that bring the hero win chance into that band and lists them best first. It works within a time budget; **Keep
searching** gives it more time.

![The Advice section: five ranked changes with the win chance after each](docs/images/advice.webp)
<sub>Advice for the fight above: removing the Assassin and the Automaton lands it in the Standard band.</sub>

## Installation

In Foundry, open **Add-on Modules → Install Module** and paste this manifest URL:

```
https://github.com/Hexnen/invincible-balancer/releases/latest/download/module.json
```

**Requirements**

- Foundry VTT v13 or newer (verified on v14).
- The Invincible system, version 2.1.0 or newer.

## Getting started

1. Enable the module and put the heroes and the enemies of an encounter on a scene.
2. As the GM, open the token controls and press **Encounter Balancer** (the scales icon).
3. Read the verdict when the simulation finishes, then press **Advise** if the fight is off the band you want.
4. Change the scene and press **Rescan scene** and **Evaluate** again, or turn on **Re-evaluate on changes**.

The balancer advises; it never changes your scene. Large scenes simulate fewer fights so the answer stays quick,
and the window says so.

## For module developers

`game.modules.get("invincible-balancer").api` has `open()`, `close()`, `toggle()`, `scan()`, `evaluate()` and
`status()`. `scan()` reads the scene without opening the window; `evaluate()` opens it and runs a rating.

## Credits

An unofficial fan module for the Invincible roleplaying game system. The bundled catalog holds ids, names and game
mechanics only, no book text.

Made by Hexnen. Bugs and ideas: [issues](https://github.com/Hexnen/invincible-balancer/issues).

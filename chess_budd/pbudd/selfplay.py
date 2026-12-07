#!/usr/bin/env python3
"""
Round-robin self-play between ELO tiers, to verify that a higher setting
really does beat a lower one.

    python selfplay.py                       # default tiers, 2 games per pairing
    python selfplay.py --tiers 500 1200 2000 --games 4
    python selfplay.py --movetime-cap 800    # make it faster (weakens top tiers)

Games are adjudicated: 8+ points of material up for 6 plies in a row is a win,
and games still going at --max-plies are scored by material.
"""

import argparse
import itertools
import random
import sys
import time

import chess

import engine as eng
from engine import Engine, PIECE_VALUES


def material(board):
    total = 0
    for pt, v in PIECE_VALUES.items():
        total += v * (len(board.pieces(pt, chess.WHITE)) - len(board.pieces(pt, chess.BLACK)))
    return total


def play_game(white_elo, black_elo, max_plies, seed):
    rng = random.Random(seed)
    board = chess.Board()
    lead_run, lead_sign = 0, 0

    while not board.is_game_over(claim_draw=True) and len(board.move_stack) < max_plies:
        elo = white_elo if board.turn == chess.WHITE else black_elo
        move, _ = Engine().think_elo(board, elo, rng=rng)
        board.push(move)

        diff = material(board)
        sign = 1 if diff >= 800 else -1 if diff <= -800 else 0
        lead_run = lead_run + 1 if sign and sign == lead_sign else (1 if sign else 0)
        lead_sign = sign
        if lead_run >= 6:
            return 1.0 if sign > 0 else 0.0, "adjudicated (material)"

    if board.is_game_over(claim_draw=True):
        res = board.result(claim_draw=True)
        return {"1-0": 1.0, "0-1": 0.0}.get(res, 0.5), res

    diff = material(board)
    if diff >= 300:
        return 1.0, "adjudicated (max plies)"
    if diff <= -300:
        return 0.0, "adjudicated (max plies)"
    return 0.5, "draw (max plies)"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tiers", type=int, nargs="+", default=[500, 900, 1200, 1500, 1800, 2200])
    ap.add_argument("--games", type=int, default=2, help="games per pairing (even = colours alternate evenly)")
    ap.add_argument("--max-plies", type=int, default=160)
    ap.add_argument("--movetime-cap", type=int, default=None, help="cap every tier's time (ms) for speed")
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()

    if args.movetime_cap:
        for t in eng.ELO_TIERS.values():
            t["movetime"] = min(t["movetime"], args.movetime_cap)

    points = {e: 0.0 for e in args.tiers}
    played = {e: 0 for e in args.tiers}
    n = 0

    for a, b in itertools.combinations(args.tiers, 2):
        score_a = 0.0
        for g in range(args.games):
            w, bl = (a, b) if g % 2 == 0 else (b, a)
            t0 = time.time()
            res, why = play_game(w, bl, args.max_plies, args.seed + n)
            n += 1
            sa = res if w == a else 1 - res
            score_a += sa
            print(f"  {w} (W) vs {bl} (B): {res:g}  [{why}]  {time.time()-t0:.0f}s", flush=True)
        points[a] += score_a
        points[b] += args.games - score_a
        played[a] += args.games
        played[b] += args.games
        print(f"{a} vs {b}: {score_a:g} - {args.games - score_a:g}", flush=True)

    print("\nStandings")
    for e in sorted(points, key=lambda k: -points[k]):
        print(f"  {e:>5}: {points[e]:g} / {played[e]}  ({100*points[e]/played[e]:.0f}%)")


if __name__ == "__main__":
    main()

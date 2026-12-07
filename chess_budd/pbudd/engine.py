#!/usr/bin/env python3
"""
Pbudd - a small chess engine in pure Python.

* Speaks UCI, so it plugs into Arena, Cute Chess, En Croissant, etc.
* Also importable: app.py uses Engine.think_elo() for the web UI.

Requires:  pip install chess
Run (UCI): python engine.py
"""

import sys
import time
import random
import chess
from openings import BOOK

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
MATE_SCORE = 100_000
MATE_THRESHOLD = MATE_SCORE - 1_000     # anything beyond this is a mate score
INFINITY = 1_000_000
MAX_PLY = 96

TT_EXACT, TT_LOWER, TT_UPPER = 0, 1, 2
TT_MAX_ENTRIES = 400_000

PIECE_VALUES = {
    chess.PAWN: 100,
    chess.KNIGHT: 320,
    chess.BISHOP: 330,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 0,
}

# ---------------------------------------------------------------------------
# ELO-based difficulty tiers
# ---------------------------------------------------------------------------
# Every knob moves in the "stronger" direction as ELO rises:
#   depth    - iterative-deepening depth cap (higher = sees more)
#   noise    - std-dev (centipawns) of Gaussian noise added to each root move
#              (lower = plays the best move more consistently)
#   blunder  - chance of playing a random legal move (lower = fewer blunders)
#   movetime - time budget in ms (higher = search completes deeper)
ELO_TIERS = {
    500:  {"depth": 3,  "noise": 90, "blunder": 0.05,  "slip": 200, "movetime": 500},
    700:  {"depth": 3,  "noise": 70, "blunder": 0.04,  "slip": 170, "movetime": 700},
    900:  {"depth": 4,  "noise": 60, "blunder": 0.03,  "slip": 150, "movetime": 1000},
    1100: {"depth": 4,  "noise": 48, "blunder": 0.025, "slip": 130, "movetime": 1400},
    1300: {"depth": 5,  "noise": 38, "blunder": 0.02,  "slip": 110, "movetime": 1800},
    1500: {"depth": 5,  "noise": 30, "blunder": 0.015, "slip": 90,  "movetime": 2200},
    1700: {"depth": 6,  "noise": 22, "blunder": 0.01,  "slip": 70,  "movetime": 2800},
    1900: {"depth": 6,  "noise": 15, "blunder": 0.005, "slip": 50,  "movetime": 3500},
    2000: {"depth": 7,  "noise": 12, "blunder": 0.0,   "slip": 0,   "movetime": 4500},
    2200: {"depth": 8,  "noise": 8,  "blunder": 0.0,   "slip": 0,   "movetime": 7000},
    2400: {"depth": 10, "noise": 3,  "blunder": 0.0,   "slip": 0,   "movetime": 10000},
}
# "blunder" = chance of a human-style slip: a random move among those within
# `slip` centipawns of the best (an inaccuracy or mistake, never a random
# piece-hanging move). Book depth also grows with ELO (see book_plies).
MIN_ELO = min(ELO_TIERS)
MAX_ELO = max(ELO_TIERS)


def tier_for(elo):
    """Return tier settings for any ELO, interpolating between defined tiers."""
    keys = sorted(ELO_TIERS)
    elo = max(keys[0], min(keys[-1], int(elo)))
    if elo in ELO_TIERS:
        return dict(ELO_TIERS[elo])
    lo = max(k for k in keys if k < elo)
    hi = min(k for k in keys if k > elo)
    t = (elo - lo) / (hi - lo)
    a, b = ELO_TIERS[lo], ELO_TIERS[hi]
    lerp = lambda k: a[k] + t * (b[k] - a[k])
    return {
        "depth": a["depth"],
        "noise": lerp("noise"),
        "blunder": lerp("blunder"),
        "slip": lerp("slip"),
        "movetime": int(lerp("movetime")),
    }


# ---------------------------------------------------------------------------
# Piece-square tables (White's point of view, index 0 = a8)
# ---------------------------------------------------------------------------
PAWN_PST = [
      0,   0,   0,   0,   0,   0,   0,   0,
     50,  50,  50,  50,  50,  50,  50,  50,
     10,  10,  20,  30,  30,  20,  10,  10,
      5,   5,  10,  25,  25,  10,   5,   5,
      0,   0,   0,  20,  20,   0,   0,   0,
      5,  -5, -10,   0,   0, -10,  -5,   5,
      5,  10,  10, -20, -20,  10,  10,   5,
      0,   0,   0,   0,   0,   0,   0,   0,
]

KNIGHT_PST = [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20,   0,   0,   0,   0, -20, -40,
    -30,   0,  10,  15,  15,  10,   0, -30,
    -30,   5,  15,  20,  20,  15,   5, -30,
    -30,   0,  15,  20,  20,  15,   0, -30,
    -30,   5,  10,  15,  15,  10,   5, -30,
    -40, -20,   0,   5,   5,   0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
]

BISHOP_PST = [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,  10,  10,   5,   0, -10,
    -10,   5,   5,  10,  10,   5,   5, -10,
    -10,   0,  10,  10,  10,  10,   0, -10,
    -10,  10,  10,  10,  10,  10,  10, -10,
    -10,   5,   0,   0,   0,   0,   5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
]

ROOK_PST = [
      0,   0,   0,   0,   0,   0,   0,   0,
      5,  10,  10,  10,  10,  10,  10,   5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
      0,   0,   0,   5,   5,   0,   0,   0,
]

QUEEN_PST = [
    -20, -10, -10,  -5,  -5, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,   5,   5,   5,   0, -10,
     -5,   0,   5,   5,   5,   5,   0,  -5,
      0,   0,   5,   5,   5,   5,   0,  -5,
    -10,   5,   5,   5,   5,   5,   0, -10,
    -10,   0,   5,   0,   0,   0,   0, -10,
    -20, -10, -10,  -5,  -5, -10, -10, -20,
]

KING_MG_PST = [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
     20,  20,   0,   0,   0,   0,  20,  20,
     20,  30,  10,   0,   0,  10,  30,  20,
]

KING_EG_PST = [
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10,   0,   0, -10, -20, -30,
    -30, -10,  20,  30,  30,  20, -10, -30,
    -30, -10,  30,  40,  40,  30, -10, -30,
    -30, -10,  30,  40,  40,  30, -10, -30,
    -30, -10,  20,  30,  30,  20, -10, -30,
    -30, -30,   0,   0,   0,   0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50,
]

PST = {
    chess.PAWN: PAWN_PST,
    chess.KNIGHT: KNIGHT_PST,
    chess.BISHOP: BISHOP_PST,
    chess.ROOK: ROOK_PST,
    chess.QUEEN: QUEEN_PST,
}

PHASE_WEIGHTS = {chess.KNIGHT: 1, chess.BISHOP: 1, chess.ROOK: 2, chess.QUEEN: 4}
MAX_PHASE = 24

# Passed-pawn bonus by relative rank (0 = own back rank, 7 = promotion rank)
PASSED_BONUS = [0, 10, 15, 30, 50, 80, 130, 0]
TEMPO = 10


# ---------------------------------------------------------------------------
# Evaluation
# ---------------------------------------------------------------------------
def evaluate(board: chess.Board) -> int:
    """Static evaluation in centipawns, from the side-to-move's perspective."""
    mg = 0
    eg = 0
    phase = 0

    pawns = {chess.WHITE: [], chess.BLACK: []}
    rook_files = {chess.WHITE: [], chess.BLACK: []}
    bishops = {chess.WHITE: 0, chess.BLACK: 0}
    kings = {}

    for square, piece in board.piece_map().items():
        pt = piece.piece_type
        color = piece.color
        idx = square ^ 56 if color == chess.WHITE else square
        sign = 1 if color == chess.WHITE else -1

        if pt == chess.KING:
            mg += sign * KING_MG_PST[idx]
            eg += sign * KING_EG_PST[idx]
            kings[color] = square
            continue

        base = PIECE_VALUES[pt] + PST[pt][idx]
        mg += sign * base
        eg += sign * base
        phase += PHASE_WEIGHTS.get(pt, 0)

        if pt == chess.PAWN:
            pawns[color].append(square)
        elif pt == chess.BISHOP:
            bishops[color] += 1
        elif pt == chess.ROOK:
            rook_files[color].append(chess.square_file(square))

    # --- Pawn structure, rooks, king shelter --------------------------------
    for color in (chess.WHITE, chess.BLACK):
        sign = 1 if color == chess.WHITE else -1
        own = pawns[color]
        enemy = pawns[not color]

        own_files = [0] * 8
        for sq in own:
            own_files[chess.square_file(sq)] += 1

        enemy_files = [0] * 8
        enemy_ranks = [[] for _ in range(8)]
        for sq in enemy:
            f = chess.square_file(sq)
            enemy_files[f] += 1
            enemy_ranks[f].append(chess.square_rank(sq))

        for f in range(8):
            if own_files[f] > 1:                       # doubled pawns
                n = own_files[f] - 1
                mg -= sign * 15 * n
                eg -= sign * 25 * n

        for sq in own:
            f = chess.square_file(sq)
            r = chess.square_rank(sq)
            rel = r if color == chess.WHITE else 7 - r

            if ((f == 0 or own_files[f - 1] == 0)
                    and (f == 7 or own_files[f + 1] == 0)):   # isolated
                mg -= sign * 12
                eg -= sign * 18

            passed = True
            for ff in (f - 1, f, f + 1):
                if 0 <= ff <= 7:
                    for er in enemy_ranks[ff]:
                        if (er > r) if color == chess.WHITE else (er < r):
                            passed = False
                            break
                if not passed:
                    break
            if passed:
                b = PASSED_BONUS[rel]
                mg += sign * b
                eg += sign * (b * 2)

        for f in rook_files[color]:                    # rooks on open files
            if own_files[f] == 0:
                bonus = 20 if enemy_files[f] == 0 else 10
                mg += sign * bonus
                eg += sign * (bonus // 2)

        if bishops[color] >= 2:                        # bishop pair
            mg += sign * 30
            eg += sign * 45

        ksq = kings.get(color)                         # pawn shield (middlegame)
        if ksq is not None:
            kf = chess.square_file(ksq)
            kr = chess.square_rank(ksq)
            krel = kr if color == chess.WHITE else 7 - kr
            if krel <= 1:
                shield = 0
                for sq in own:
                    if abs(chess.square_file(sq) - kf) <= 1:
                        r = chess.square_rank(sq)
                        prel = r if color == chess.WHITE else 7 - r
                        if 1 <= prel - krel <= 2:
                            shield += 1
                mg += sign * 10 * min(shield, 3)

    phase = min(phase, MAX_PHASE)
    score = (mg * phase + eg * (MAX_PHASE - phase)) // MAX_PHASE

    score = score if board.turn == chess.WHITE else -score
    return score + TEMPO


def _to_tt(score, ply):
    if score >= MATE_THRESHOLD:
        return score + ply
    if score <= -MATE_THRESHOLD:
        return score - ply
    return score


def _from_tt(score, ply):
    if score >= MATE_THRESHOLD:
        return score - ply
    if score <= -MATE_THRESHOLD:
        return score + ply
    return score


def format_score(score):
    """UCI-style score string."""
    if abs(score) >= MATE_THRESHOLD:
        n = (MATE_SCORE - abs(score) + 1) // 2
        return f"mate {n if score > 0 else -n}"
    return f"cp {score}"


# ---------------------------------------------------------------------------
# Search
# ---------------------------------------------------------------------------
class TimeUp(Exception):
    pass


class Engine:
    def __init__(self):
        self.nodes = 0
        self.deadline = None
        self.tt = {}
        self.partial = None
        self.last_book = False
        self._reset()

    def _reset(self):
        self.nodes = 0
        self.killers = [[None, None] for _ in range(MAX_PLY)]
        self.history = [[0] * 64 for _ in range(64)]
        self.tt = {}
        self.partial = None

    # -- housekeeping -------------------------------------------------------
    def _tick(self):
        self.nodes += 1
        if self.deadline is not None and (self.nodes & 511) == 0:
            if time.monotonic() > self.deadline:
                raise TimeUp

    def _order_moves(self, board, moves, ply, tt_move=None):
        scored = []
        killers = self.killers[ply] if ply < MAX_PLY else ()
        for m in moves:
            if m == tt_move:
                s = 1_000_000
            elif m.promotion:
                s = 900_000 + PIECE_VALUES[m.promotion]
            elif board.is_capture(m):
                victim = board.piece_at(m.to_square)
                v = PIECE_VALUES[victim.piece_type] if victim else PIECE_VALUES[chess.PAWN]
                attacker = board.piece_at(m.from_square)
                a = PIECE_VALUES[attacker.piece_type] if attacker else 0
                s = 800_000 + v * 16 - a          # MVV-LVA
            elif m in killers:
                s = 700_000
            else:
                s = self.history[m.from_square][m.to_square]
            scored.append((s, m))
        scored.sort(key=lambda x: -x[0])
        return [m for _, m in scored]

    # -- quiescence ---------------------------------------------------------
    def quiesce(self, board, alpha, beta, ply):
        self._tick()

        if ply >= MAX_PLY:
            return evaluate(board)
        if board.is_insufficient_material():
            return 0

        if board.is_check():
            moves = self._order_moves(board, list(board.legal_moves), ply)
            if not moves:
                return -MATE_SCORE + ply
            best = -INFINITY
            for move in moves:
                board.push(move)
                score = -self.quiesce(board, -beta, -alpha, ply + 1)
                board.pop()
                if score > best:
                    best = score
                if score > alpha:
                    alpha = score
                if alpha >= beta:
                    break
            return best

        stand_pat = evaluate(board)
        if stand_pat >= beta:
            return stand_pat
        if stand_pat > alpha:
            alpha = stand_pat

        candidates = list(board.generate_legal_captures())
        for move in self._order_moves(board, candidates, ply):
            if not move.promotion:                    # delta pruning
                victim = board.piece_at(move.to_square)
                gain = PIECE_VALUES[victim.piece_type] if victim else PIECE_VALUES[chess.PAWN]
                if stand_pat + gain + 200 < alpha:
                    continue

            board.push(move)
            score = -self.quiesce(board, -beta, -alpha, ply + 1)
            board.pop()

            if score >= beta:
                return score
            if score > alpha:
                alpha = score

        return alpha

    # -- main alpha-beta (negamax + PVS) -----------------------------------
    def negamax(self, board, depth, alpha, beta, ply, allow_null=True):
        self._tick()

        if ply > 0:
            if board.halfmove_clock >= 100 or board.is_insufficient_material():
                return 0
            if board.halfmove_clock >= 4 and board.is_repetition(2):
                return 0

        in_check = board.is_check()
        if in_check and ply < 40:
            depth += 1                                 # check extension

        if depth <= 0:
            return self.quiesce(board, alpha, beta, ply)

        # mate-distance pruning
        if ply > 0:
            alpha = max(alpha, -MATE_SCORE + ply)
            beta = min(beta, MATE_SCORE - ply - 1)
            if alpha >= beta:
                return alpha

        alpha_orig = alpha

        # transposition table probe
        key = board._transposition_key()
        tt_move = None
        entry = self.tt.get(key)
        if entry is not None:
            e_depth, e_flag, e_score, tt_move = entry
            if e_depth >= depth and ply > 0:
                s = _from_tt(e_score, ply)
                if e_flag == TT_EXACT:
                    return s
                if e_flag == TT_LOWER:
                    alpha = max(alpha, s)
                else:
                    beta = min(beta, s)
                if alpha >= beta:
                    return s

        # null-move pruning
        if (allow_null and ply > 0 and not in_check and depth >= 3
                and beta < MATE_THRESHOLD
                and board.occupied_co[board.turn] & ~(board.pawns | board.kings)
                and evaluate(board) >= beta):
            board.push(chess.Move.null())
            score = -self.negamax(board, depth - 3, -beta, -beta + 1, ply + 1, False)
            board.pop()
            if score >= beta:
                return beta

        moves = self._order_moves(board, list(board.legal_moves), ply, tt_move)
        if not moves:
            return (-MATE_SCORE + ply) if in_check else 0

        best = -INFINITY
        best_move = None
        for i, move in enumerate(moves):
            is_cap = board.is_capture(move)            # must be read BEFORE push
            board.push(move)
            if i == 0:
                score = -self.negamax(board, depth - 1, -beta, -alpha, ply + 1)
            else:
                reduction = 0
                if (depth >= 3 and i >= 4 and not in_check and not is_cap
                        and not move.promotion and not board.is_check()):
                    reduction = 1                      # late-move reduction
                score = -self.negamax(board, depth - 1 - reduction,
                                      -alpha - 1, -alpha, ply + 1)
                if score > alpha and (reduction or score < beta):
                    score = -self.negamax(board, depth - 1, -beta, -alpha, ply + 1)
            board.pop()

            if score > best:
                best = score
                best_move = move
            if score > alpha:
                alpha = score
            if alpha >= beta:
                if not is_cap and not move.promotion:
                    if ply < MAX_PLY:
                        if self.killers[ply][0] != move:
                            self.killers[ply][1] = self.killers[ply][0]
                            self.killers[ply][0] = move
                    self.history[move.from_square][move.to_square] += depth * depth
                break

        # transposition table store
        if best <= alpha_orig:
            flag = TT_UPPER
        elif best >= beta:
            flag = TT_LOWER
        else:
            flag = TT_EXACT
        old = self.tt.get(key)
        if old is None or old[0] <= depth:
            if len(self.tt) >= TT_MAX_ENTRIES:
                self.tt.clear()
            self.tt[key] = (depth, flag, _to_tt(best, ply), best_move)

        return best

    # -- root (full-strength) -----------------------------------------------
    def search_root(self, board, depth, prev_best):
        alpha, beta = -INFINITY, INFINITY
        best_score = -INFINITY
        best_move = None
        self.partial = None

        moves = self._order_moves(board, list(board.legal_moves), 0, prev_best)
        for i, move in enumerate(moves):
            board.push(move)
            if i == 0:
                score = -self.negamax(board, depth - 1, -beta, -alpha, 1)
            else:
                score = -self.negamax(board, depth - 1, -alpha - 1, -alpha, 1)
                if alpha < score < beta:
                    score = -self.negamax(board, depth - 1, -beta, -alpha, 1)
            board.pop()

            if score > best_score:
                best_score = score
                best_move = move
                # If time runs out mid-iteration, this is still a valid result:
                # the previous best move is searched first, so anything that
                # beats it is a genuine improvement.
                self.partial = (move, score)
            if score > alpha:
                alpha = score

        return best_move, best_score

    # -- iterative deepening (used by UCI) ----------------------------------
    def think(self, board, max_depth=64, movetime_ms=2000, verbose=True):
        board = board.copy()          # a TimeUp mid-search can't corrupt caller's board
        self._reset()

        legal = list(board.legal_moves)
        if not legal:
            return None, 0
        if len(legal) == 1:
            return legal[0], 0

        start = time.monotonic()
        end = start + movetime_ms / 1000.0
        best_move, best_score = legal[0], 0

        for depth in range(1, max_depth + 1):
            # Depth 1 always completes so we never return without an answer.
            self.deadline = None if depth == 1 else end
            iter_start = time.monotonic()
            try:
                move, score = self.search_root(board, depth, best_move)
            except TimeUp:
                if self.partial:
                    best_move, best_score = self.partial
                break

            if move is not None:
                best_move, best_score = move, score

            now = time.monotonic()
            elapsed = max(now - start, 1e-6)
            if verbose:
                print(f"info depth {depth} score {format_score(best_score)} "
                      f"nodes {self.nodes} nps {int(self.nodes / elapsed)} "
                      f"time {int(elapsed * 1000)} pv {best_move.uci()}",
                      flush=True)

            if abs(best_score) >= MATE_THRESHOLD:
                break
            if now + (now - iter_start) * 2.5 > end:
                break

        return best_move, best_score

    # -- scores every legal root move (used for ELO play) --------------------
    def search_root_all(self, board, tier):
        """Iterative deepening that scores every root move.
        Returns a list of (move, score) from the last fully completed depth."""
        self._reset()
        moves = list(board.legal_moves)
        if not moves:
            return []
        if len(moves) == 1:
            return [(moves[0], 0)]

        # Moves that score more than `margin` below the best can't realistically
        # win after noise is added, so they get a cheap fail-low search.
        margin = tier.get("margin") or max(100, int(3 * tier["noise"]),
                                          int(tier.get("slip", 0)) + 50)
        end = time.monotonic() + tier["movetime"] / 1000.0

        ordered = self._order_moves(board, moves, 0)
        results = None

        for depth in range(1, tier["depth"] + 1):
            self.deadline = None if depth == 1 else end
            try:
                results = self._score_all(board, ordered, depth, margin)
            except TimeUp:
                break
            ordered = [m for m, _ in sorted(results, key=lambda r: -r[1])]
            if results and max(s for _, s in results) >= MATE_THRESHOLD:
                break

        return results

    def _score_all(self, board, ordered, depth, margin):
        best = -INFINITY
        out = []
        for move in ordered:
            floor = best - margin if best > -INFINITY else -INFINITY
            board.push(move)
            score = -self.negamax(board, depth - 1, -INFINITY, -floor, 1)
            board.pop()
            out.append((move, score))
            if score > best:
                best = score
        return out

    # -- ELO-aware move selection -------------------------------------------
    def think_elo(self, board, elo, rng=random, use_book=True, time_cap_ms=None):
        """Pick a move whose quality roughly matches `elo`.
        Returns (move, score); score is the engine's true evaluation of the
        position (side-to-move perspective), independent of the noise.
        self.last_book tells whether the move came from the opening book."""
        self.last_book = False
        if use_book:
            bm = BOOK.pick(board, rng, book_plies(elo))
            if bm is not None and bm in board.legal_moves:
                self.last_book = True
                return bm, evaluate(board)

        tier = tier_for(elo)
        if time_cap_ms is not None:
            tier["movetime"] = max(80, min(tier["movetime"], int(time_cap_ms)))
        work = board.copy()
        scored = self.search_root_all(work, tier)
        if not scored:
            return None, 0

        true_best = max(s for _, s in scored)

        if rng.random() < tier["blunder"]:
            pool = [m for m, s in scored if s >= true_best - tier["slip"]]
            return rng.choice(pool), true_best

        noise = tier["noise"]
        best_move, best_val = None, -float("inf")
        for move, score in scored:
            val = score + rng.gauss(0, noise)
            if val > best_val:
                best_val, best_move = val, move
        return best_move, true_best


def book_plies(elo):
    """How many plies of theory the bot follows (more at higher ELO)."""
    return min(24, 6 + max(0, int(elo) - 500) // 100)


# ---------------------------------------------------------------------------
# UCI plumbing (only used if you run engine.py directly)
# ---------------------------------------------------------------------------
def parse_position(parts):
    board = chess.Board()

    if "fen" in parts:
        i = parts.index("fen") + 1
        fen_parts = []
        while i < len(parts) and parts[i] != "moves":
            fen_parts.append(parts[i])
            i += 1
        board = chess.Board(" ".join(fen_parts))

    if "moves" in parts:
        for token in parts[parts.index("moves") + 1:]:
            board.push_uci(token)

    return board


def parse_go(parts):
    opts = {"depth": None, "movetime": None, "wtime": None, "btime": None,
            "winc": 0, "binc": 0, "infinite": False}
    i = 1
    while i < len(parts):
        p = parts[i]
        if p in ("movetime", "depth", "wtime", "btime", "winc", "binc"):
            try:
                opts[p] = int(parts[i + 1])
            except (IndexError, ValueError):
                pass
            i += 2
        elif p == "infinite":
            opts["infinite"] = True
            i += 1
        else:
            i += 1
    return opts


def uci_loop():
    engine = Engine()
    board = chess.Board()
    limit_strength = False
    uci_elo = 1500

    while True:
        try:
            line = input().strip()
        except EOFError:
            break
        if not line:
            continue

        parts = line.split()
        cmd = parts[0]

        try:
            if cmd == "uci":
                print("id name Pbudd 1.1", flush=True)
                print("id author you", flush=True)
                print("option name UCI_LimitStrength type check default false", flush=True)
                print(f"option name UCI_Elo type spin default 1500 "
                      f"min {MIN_ELO} max {MAX_ELO}", flush=True)
                print("uciok", flush=True)

            elif cmd == "isready":
                print("readyok", flush=True)

            elif cmd == "setoption":
                lower = [p.lower() for p in parts]
                if "name" in lower and "value" in lower:
                    n = lower.index("name")
                    v = lower.index("value")
                    name = " ".join(lower[n + 1:v])
                    value = " ".join(parts[v + 1:])
                    if name == "uci_limitstrength":
                        limit_strength = value.lower() == "true"
                    elif name == "uci_elo":
                        uci_elo = max(MIN_ELO, min(MAX_ELO, int(value)))

            elif cmd == "ucinewgame":
                board = chess.Board()

            elif cmd == "position":
                board = parse_position(parts)

            elif cmd == "go":
                opts = parse_go(parts)

                if limit_strength:
                    move, _ = engine.think_elo(board, uci_elo)
                else:
                    movetime = opts["movetime"]
                    if movetime is None and opts["wtime"] is not None:
                        if board.turn == chess.WHITE:
                            remaining, inc = opts["wtime"], opts["winc"]
                        else:
                            remaining, inc = opts["btime"] or 0, opts["binc"]
                        movetime = max(50, remaining / 30 + inc * 0.8)
                        movetime = min(movetime, max(50, remaining - 200))
                    if movetime is None:
                        if opts["depth"] is not None:
                            movetime = 10 ** 9            # depth-limited, no clock
                        elif opts["infinite"]:
                            movetime = 10_000             # no "stop" support; cap it
                        else:
                            movetime = 2000
                    move, _ = engine.think(board, opts["depth"] or 64, int(movetime))

                print(f"bestmove {move.uci() if move else '0000'}", flush=True)

            elif cmd == "quit":
                break

            elif cmd == "d":
                print(board, flush=True)

        except Exception as exc:  # never let a bad command kill the engine
            print(f"info string error: {exc}", flush=True)


if __name__ == "__main__":
    uci_loop()

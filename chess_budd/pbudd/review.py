"""Chess.com-style move classification."""
import math
import time
import chess
from engine import Engine, PIECE_VALUES, MATE_SCORE, MATE_THRESHOLD, INFINITY, TimeUp
from openings import BOOK


def win_pct(cp):
    cp = max(-1500, min(1500, cp))
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def move_accuracy(loss):
    return max(0.0, min(100.0, 103.1668 * math.exp(-0.04354 * loss) - 3.1669))


def _val(piece):
    return 10_000 if piece.piece_type == chess.KING else PIECE_VALUES[piece.piece_type]


def net_sacrifice(board, move):
    """Rough material given up by the move (SEE-lite on the destination square)."""
    piece = board.piece_at(move.from_square)
    if piece is None or piece.piece_type in (chess.KING, chess.PAWN):
        return 0
    captured = board.piece_at(move.to_square)
    got = PIECE_VALUES[captured.piece_type] if captured else 0
    b = board.copy()
    b.push(move)
    att = [b.piece_at(s) for s in b.attackers(not board.turn, move.to_square)]
    if not att:
        return 0
    cheapest = min(_val(p) for p in att)
    defended = bool(b.attackers(board.turn, move.to_square))
    mine = PIECE_VALUES[piece.piece_type]
    return mine - (cheapest if defended else 0) - got


def to_white(score, mover_white):
    return score if mover_white else -score


def review_move(board, move, depth=6, ms=700):
    eng = Engine()
    mover_white = board.turn == chess.WHITE
    legal = list(board.legal_moves)
    after = board.copy()
    after.push(move)
    book = BOOK.in_book(after)
    san = board.san(move)

    if len(legal) == 1:
        eng._reset()
        played = -eng.negamax(after, 3, -INFINITY, INFINITY, 1)
        best_move, best, second = move, played, None
    else:
        scored = eng.search_root_all(board.copy(), {"depth": depth, "noise": 0,
                                                    "movetime": ms, "margin": 250}) or []
        best_move, best = max(scored, key=lambda x: x[1])
        others = [s for m, s in scored if m != best_move]
        second = max(others) if others else None
        played = dict(scored).get(move)
        if played is None or played <= best - 250:
            eng.deadline = time.monotonic() + 1.5
            try:
                played = -eng.negamax(after.copy(), depth - 1, -INFINITY, INFINITY, 1)
            except TimeUp:
                played = min(best - 250, played if played is not None else best - 250)
        played = min(played, best) if move == best_move else played

    wp_best, wp_played = win_pct(best), win_pct(played)
    loss = max(0.0, wp_best - wp_played)
    near_best = move == best_move or loss < 2

    if book:
        cls = "book"
    elif near_best and net_sacrifice(board, move) >= 250 and played > -100 and wp_best < 92:
        cls = "brilliant"
    elif (near_best and second is not None and len(legal) > 2
          and wp_best - win_pct(second) >= 12 and wp_best < 80):
        cls = "great"
    elif move == best_move or loss < 0.5:
        cls = "best"
    elif loss < 2:
        cls = "excellent"
    elif loss < 5:
        cls = "good"
    elif loss < 10:
        cls = "inaccuracy"
    elif loss < 20:
        cls = "mistake"
    else:
        cls = "blunder"

    mate = None
    if abs(played) >= MATE_THRESHOLD:
        n = (MATE_SCORE - abs(played) + 1) // 2
        w = to_white(played, mover_white)
        mate = n if w > 0 else -n
    return {
        "uci": move.uci(), "san": san, "cls": cls,
        "best_uci": best_move.uci(), "best_san": board.san(best_move),
        "best_eval": int(max(-2000, min(2000, to_white(best, mover_white)))),
        "eval": int(max(-2000, min(2000, to_white(played, mover_white)))),
        "mate": mate, "loss": round(loss, 1),
        "acc": round(move_accuracy(loss), 1),
        "opening": BOOK.name_at(after),
    }

#!/usr/bin/env python3
"""
Flask backend for the Pbudd web UI.

Run:  python app.py      then open http://127.0.0.1:5000
"""

import os
import threading

import chess
from flask import Flask, jsonify, render_template, request

from engine import Engine, ELO_TIERS, MATE_SCORE, MATE_THRESHOLD, MIN_ELO, MAX_ELO
from openings import BOOK
from review import review_move
from rooms import bp as rooms_bp

app = Flask(__name__)
app.register_blueprint(rooms_bp)

# The engine is CPU-bound pure Python. Limit how many searches run at once so
# a few quick clicks can't starve the machine.
_slots = threading.BoundedSemaphore(max(1, (os.cpu_count() or 1)))


def build_board(fen, moves):
    """Prefer rebuilding from the move list (keeps repetition history so the
    engine can avoid/claim threefold repetition). Fall back to the bare FEN."""
    target = chess.Board(fen)                      # raises ValueError if invalid
    if isinstance(moves, list):
        try:
            board = chess.Board()
            for uci in moves:
                board.push_uci(str(uci))
            if board.board_fen() == target.board_fen() and board.turn == target.turn:
                return board
        except ValueError:
            pass
    return target


def eval_for_white(board, score):
    """Convert a side-to-move score into a White-perspective eval + mate flag."""
    white = score if board.turn == chess.WHITE else -score
    if abs(white) >= MATE_THRESHOLD:
        n = (MATE_SCORE - abs(white) + 1) // 2
        return (MATE_SCORE if white > 0 else -MATE_SCORE), (n if white > 0 else -n)
    return int(white), None


@app.route("/")
def index():
    return render_template("index.html", elos=sorted(ELO_TIERS))


@app.route("/play")
def lobby():
    return render_template("lobby.html")


@app.route("/room/<code>")
def room_page(code):
    return render_template("room.html", code=code)


@app.route("/get_move", methods=["POST"])
def get_move():
    data = request.get_json(silent=True) or {}

    fen = data.get("fen")
    if not isinstance(fen, str):
        return jsonify(error="Missing 'fen'."), 400

    try:
        elo = int(data.get("elo", 1500))
    except (TypeError, ValueError):
        return jsonify(error="'elo' must be a number."), 400
    elo = max(MIN_ELO, min(MAX_ELO, elo))

    try:
        board = build_board(fen, data.get("moves"))
    except ValueError:
        return jsonify(error="Invalid FEN."), 400

    if board.is_game_over(claim_draw=True):
        return jsonify(error="Game is already over."), 400

    if not _slots.acquire(timeout=30):
        return jsonify(error="Server busy, try again."), 503
    try:
        engine = Engine()
        cap = None
        clk = data.get("clock")
        if isinstance(clk, dict):
            try:
                ms, inc = float(clk.get("ms", 0)), float(clk.get("inc", 0))
                cap = max(80, min(ms * 0.5, ms / 25 + inc * 0.8))
            except (TypeError, ValueError):
                cap = None
        move, score = engine.think_elo(board, elo, time_cap_ms=cap)
    finally:
        _slots.release()

    if move is None:
        return jsonify(error="No legal moves."), 400

    cp, mate = eval_for_white(board, score)
    return jsonify(
        move=move.uci(),
        **{"from": chess.square_name(move.from_square)},
        to=chess.square_name(move.to_square),
        promotion=chess.piece_symbol(move.promotion) if move.promotion else None,
        eval=cp,
        mate=mate,
        book=engine.last_book,
        opening=BOOK.opening_for([m.uci() for m in board.move_stack] + [move.uci()]),
    )


@app.route("/analyze", methods=["POST"])
def analyze():
    """Review a slice of a finished game: plies [start, start+count)."""
    data = request.get_json(silent=True) or {}
    moves = data.get("moves")
    if not isinstance(moves, list) or len(moves) > 400:
        return jsonify(error="Bad 'moves'."), 400
    try:
        start = max(0, int(data.get("start", 0)))
        count = max(1, min(6, int(data.get("count", 4))))
    except (TypeError, ValueError):
        return jsonify(error="Bad range."), 400

    try:
        board = chess.Board()
        for u in moves[:start]:
            board.push_uci(str(u))
        parsed = [chess.Move.from_uci(str(u)) for u in moves]
    except ValueError:
        return jsonify(error="Illegal move list."), 400

    out = []
    if not _slots.acquire(timeout=60):
        return jsonify(error="Server busy."), 503
    try:
        for i in range(start, min(len(moves), start + count)):
            if parsed[i] not in board.legal_moves:
                return jsonify(error="Illegal move list."), 400
            out.append(review_move(board, parsed[i]))
            board.push(parsed[i])
    finally:
        _slots.release()
    return jsonify(results=out, total=len(moves), opening=BOOK.opening_for([str(u) for u in moves]))


if __name__ == "__main__":
    app.run(
        host=os.environ.get("HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", 5000)),
        debug=False,
        threaded=True,
    )

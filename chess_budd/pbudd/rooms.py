"""Multiplayer rooms (in-memory, polled by the browser)."""
import secrets
import threading
import time

import chess
from flask import Blueprint, jsonify, request

bp = Blueprint("rooms", __name__)
_lock = threading.RLock()
ROOMS = {}
ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
MAX_AGE = 24 * 3600


def _now():
    return time.time()


def _clean(s, n):
    return " ".join(str(s or "").split())[:n]


def _code():
    while True:
        c = "".join(secrets.choice(ALPHABET) for _ in range(6))
        if c not in ROOMS:
            return c


def _parse_time(v):
    if not v or v == "none":
        return None
    try:
        base, inc = str(v).split("+")
        base, inc = int(base), int(inc)
    except ValueError:
        return None
    if not (10 <= base <= 10800 and 0 <= inc <= 60):
        return None
    return {"base": base, "inc": inc}


def _reset_game(room):
    room["moves"] = []
    room["result"] = None
    room["draw_offer"] = None
    room["rematch_offer"] = None
    base = (room["time"]["base"] * 1000) if room["time"] else 0
    room["clock"] = {"w": base, "b": base, "last": None}
    room["version"] += 1


def _turn(room):
    return "w" if len(room["moves"]) % 2 == 0 else "b"


def _running(room):
    return (room["time"] is not None and room["result"] is None
            and len(room["moves"]) >= 2 and room["clock"]["last"] is not None)


def _tick(room):
    if _running(room):
        t = _turn(room)
        left = room["clock"][t] - (_now() - room["clock"]["last"]) * 1000
        if left <= 0:
            room["clock"][t] = 0
            room["clock"]["last"] = None
            room["result"] = {"result": "0-1" if t == "w" else "1-0", "reason": "timeout"}
            room["version"] += 1


def _clock_view(room):
    c = {"w": room["clock"]["w"], "b": room["clock"]["b"]}
    run = _running(room)
    if run:
        t = _turn(room)
        c[t] = max(0, c[t] - (_now() - room["clock"]["last"]) * 1000)
    return {"enabled": room["time"] is not None, "w": int(c["w"]), "b": int(c["b"]),
            "running": run, "inc": (room["time"] or {}).get("inc", 0)}


def _seat(room, token):
    for c in ("w", "b"):
        if token and room["players"][c] == token:
            return c
    return None


def _board(room):
    b = chess.Board()
    for u in room["moves"]:
        b.push_uci(u)
    return b


def _payload(room, token):
    names = room["names"]
    return {
        "version": room["version"], "code": room["code"], "moves": room["moves"],
        "turn": _turn(room), "you": _seat(room, token) or "s",
        "players": {c: (names.get(room["players"][c]) if room["players"][c] else None) for c in ("w", "b")},
        "result": room["result"], "draw_offer": room["draw_offer"],
        "rematch_offer": room["rematch_offer"], "clock": _clock_view(room),
        "time": room["time"], "chat": room["chat"][-100:],
    }


def _get(code):
    room = ROOMS.get(str(code).lower())
    if room:
        _tick(room)
    return room


def _err(msg, status=400):
    return jsonify(error=msg), status


@bp.post("/api/room")
def create():
    d = request.get_json(silent=True) or {}
    color = d.get("color", "random")
    if color not in ("w", "b"):
        color = secrets.choice(["w", "b"])
    token = secrets.token_urlsafe(16)
    with _lock:
        for k in [k for k, r in ROOMS.items() if _now() - r["created"] > MAX_AGE]:
            del ROOMS[k]
        code = _code()
        room = {"code": code, "created": _now(), "players": {"w": None, "b": None},
                "names": {token: _clean(d.get("name"), 20) or "Guest"},
                "time": _parse_time(d.get("time")), "chat": [], "version": 0}
        room["players"][color] = token
        _reset_game(room)
        ROOMS[code] = room
    return jsonify(code=code, token=token, color=color)


@bp.post("/api/room/<code>/join")
def join(code):
    d = request.get_json(silent=True) or {}
    token = d.get("token")
    name = _clean(d.get("name"), 20) or "Guest"
    with _lock:
        room = _get(code)
        if not room:
            return _err("Room not found.", 404)
        if not token or token not in room["names"]:
            token = secrets.token_urlsafe(16)
        room["names"][token] = name
        if _seat(room, token) is None:
            for c in ("w", "b"):
                if room["players"][c] is None:
                    room["players"][c] = token
                    break
        room["version"] += 1
        return jsonify(token=token, you=_seat(room, token) or "s")


@bp.get("/api/room/<code>/state")
def state(code):
    token = request.args.get("token")
    try:
        v = int(request.args.get("v", -1))
    except ValueError:
        v = -1
    with _lock:
        room = _get(code)
        if not room:
            return _err("Room not found.", 404)
        if room["version"] == v:
            return jsonify(unchanged=True, clock=_clock_view(room))
        return jsonify(_payload(room, token))


@bp.post("/api/room/<code>/move")
def move(code):
    d = request.get_json(silent=True) or {}
    token, uci = d.get("token"), str(d.get("uci", ""))
    with _lock:
        room = _get(code)
        if not room:
            return _err("Room not found.", 404)
        if room["result"]:
            return _err("The game is over.", 409)
        turn = _turn(room)
        if _seat(room, token) != turn:
            return _err("It is not your turn.", 403)
        if not (room["players"]["w"] and room["players"]["b"]):
            return _err("Waiting for an opponent.", 409)
        board = _board(room)
        try:
            mv = chess.Move.from_uci(uci)
        except ValueError:
            return _err("Bad move.")
        if mv not in board.legal_moves:
            return _err("Illegal move.")

        if room["time"] and len(room["moves"]) >= 2:
            room["clock"][turn] -= (_now() - room["clock"]["last"]) * 1000
            if room["clock"][turn] <= 0:
                room["clock"][turn] = 0
                room["clock"]["last"] = None
                room["result"] = {"result": "0-1" if turn == "w" else "1-0", "reason": "timeout"}
                room["version"] += 1
                return _err("You ran out of time.", 409)

        room["moves"].append(mv.uci())
        board.push(mv)
        n = len(room["moves"])
        if room["time"]:
            if n >= 3:
                room["clock"][turn] += room["time"]["inc"] * 1000
            if n >= 2:
                room["clock"]["last"] = _now()
        room["draw_offer"] = None

        if board.is_checkmate():
            room["result"] = {"result": "1-0" if turn == "w" else "0-1", "reason": "checkmate"}
        elif board.is_stalemate():
            room["result"] = {"result": "1/2-1/2", "reason": "stalemate"}
        elif board.is_insufficient_material():
            room["result"] = {"result": "1/2-1/2", "reason": "insufficient material"}
        elif board.is_repetition(3):
            room["result"] = {"result": "1/2-1/2", "reason": "threefold repetition"}
        elif board.halfmove_clock >= 100:
            room["result"] = {"result": "1/2-1/2", "reason": "50-move rule"}
        room["version"] += 1
        return jsonify(_payload(room, token))


@bp.post("/api/room/<code>/resign")
def resign(code):
    d = request.get_json(silent=True) or {}
    with _lock:
        room = _get(code)
        if not room:
            return _err("Room not found.", 404)
        seat = _seat(room, d.get("token"))
        if not seat or room["result"] or not room["moves"]:
            return _err("Cannot resign now.", 409)
        room["result"] = {"result": "0-1" if seat == "w" else "1-0", "reason": "resignation"}
        room["version"] += 1
        return jsonify(_payload(room, d.get("token")))


@bp.post("/api/room/<code>/draw")
def draw(code):
    d = request.get_json(silent=True) or {}
    token, action = d.get("token"), d.get("action")
    with _lock:
        room = _get(code)
        if not room:
            return _err("Room not found.", 404)
        seat = _seat(room, token)
        if not seat or room["result"] or not room["moves"]:
            return _err("Cannot do that now.", 409)
        other = "b" if seat == "w" else "w"
        if action == "offer":
            room["draw_offer"] = seat
        elif action == "accept" and room["draw_offer"] == other:
            room["result"] = {"result": "1/2-1/2", "reason": "agreement"}
            room["draw_offer"] = None
        elif action == "decline" and room["draw_offer"] == other:
            room["draw_offer"] = None
        else:
            return _err("Nothing to do.")
        room["version"] += 1
        return jsonify(_payload(room, token))


@bp.post("/api/room/<code>/rematch")
def rematch(code):
    d = request.get_json(silent=True) or {}
    token = d.get("token")
    with _lock:
        room = _get(code)
        if not room:
            return _err("Room not found.", 404)
        seat = _seat(room, token)
        if not seat or not room["result"]:
            return _err("Cannot do that now.", 409)
        other = "b" if seat == "w" else "w"
        if room["rematch_offer"] == other:
            room["players"]["w"], room["players"]["b"] = room["players"]["b"], room["players"]["w"]
            _reset_game(room)
        else:
            room["rematch_offer"] = seat
            room["version"] += 1
        return jsonify(_payload(room, token))


@bp.post("/api/room/<code>/chat")
def chat(code):
    d = request.get_json(silent=True) or {}
    token, text = d.get("token"), _clean(d.get("text"), 300)
    with _lock:
        room = _get(code)
        if not room or not text:
            return _err("Nothing to send.")
        if token not in room["names"]:
            return _err("Join the room first.", 403)
        room["chat"].append({"name": room["names"][token], "text": text,
                             "c": _seat(room, token) or "s"})
        room["chat"] = room["chat"][-200:]
        room["version"] += 1
        return jsonify(ok=True, version=room["version"])

# Pbudd

## Put it online (no local running)
1. Create a free GitHub account, make a new repository, and upload everything in this folder.
2. Create a free Render account (render.com) -> New -> Blueprint (or Web Service) -> pick the repository.
   `render.yaml` already has the build and start commands. Choose the "Starter" plan for a playable bot
   (the free plan has a tiny CPU, so the bot is weaker and analysis is slow, and it sleeps when idle).
3. When the deploy finishes you get a public URL like https://pbudd-chess.onrender.com
   - Bot game: the URL itself.  Friends: <URL>/play
Any host that runs Python/gunicorn works the same way (Railway, Fly.io, a VPS). Keep ONE worker:
game rooms live in memory, so a restart/redeploy (or free-plan sleep) ends running games.

## Run locally (optional)
    pip install -r requirements.txt
    python app.py

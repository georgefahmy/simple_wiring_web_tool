FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py catalog.py db.py starter_project.py admin_insights.py guide_content.py ./
COPY avionics_library ./avionics_library
COPY templates ./templates
COPY static ./static
COPY data ./data

ENV PORT=5008
EXPOSE 5008

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"5008\")}/api/health', timeout=3)"

CMD ["sh", "-c", "gunicorn -w 2 --threads 4 --worker-class gthread --keep-alive 5 -b 0.0.0.0:${PORT:-5008} app:app"]

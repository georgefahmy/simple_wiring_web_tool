FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py catalog.py starter_project.py ./
COPY templates ./templates
COPY static ./static
COPY data ./data

ENV PORT=5005
EXPOSE 5005

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5005/api/health', timeout=3)"

CMD ["gunicorn", "-w", "2", "-b", "0.0.0.0:5005", "app:app"]

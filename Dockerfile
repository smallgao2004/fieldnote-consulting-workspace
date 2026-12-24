FROM python:3.12-slim
WORKDIR /opt/fieldnote
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PORT=10000 HOST=0.0.0.0 FIELDNOTE_DATA_DIR=/data
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
COPY demo_seed ./demo_seed
COPY server.py .
RUN useradd --create-home fieldnote && mkdir -p /data && chown -R fieldnote:fieldnote /data
USER fieldnote
EXPOSE 10000
CMD ["python", "-B", "server.py"]


#!/bin/bash
# Record the X11 display using ffmpeg

set -e

# Default values
DISPLAY="${DISPLAY:-:99}"
OUTPUT_DIR="${OUTPUT_DIR:-/recordings}"
FRAMERATE="${FRAMERATE:-60}"
RESOLUTION="${RESOLUTION:-3840x2160}"
CODEC="${CODEC:-libx264}"
BITRATE="${BITRATE:-40M}"
FORMAT="${FORMAT:-mp4}"
PRESET="${PRESET:-fast}"

# Parse resolution
WIDTH=$(echo $RESOLUTION | cut -d'x' -f1)
HEIGHT=$(echo $RESOLUTION | cut -d'x' -f2)

# Generate filename
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
OUTPUT_FILE="${OUTPUT_DIR}/recording_${TIMESTAMP}.${FORMAT}"
PID_FILE="/tmp/ffmpeg_recording.pid"
INFO_FILE="/tmp/ffmpeg_recording.info"

# Check for hardware encoding
detect_encoder() {
    # Try NVENC first (NVIDIA)
    if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q "h264_nvenc"; then
        if nvidia-smi &>/dev/null; then
            echo "h264_nvenc"
            return
        fi
    fi

    # Try VAAPI (Intel/AMD)
    if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q "h264_vaapi"; then
        if [ -e /dev/dri/renderD128 ]; then
            echo "h264_vaapi"
            return
        fi
    fi

    # Fallback to software
    echo "libx264"
}

start_recording() {
    if [ -f "$PID_FILE" ]; then
        echo "Recording already in progress"
        exit 1
    fi

    ENCODER=$(detect_encoder)
    echo "Using encoder: $ENCODER"

    # Build ffmpeg command based on encoder
    case $ENCODER in
        h264_nvenc)
            ENCODER_OPTS="-c:v h264_nvenc -preset p4 -b:v $BITRATE"
            ;;
        h264_vaapi)
            ENCODER_OPTS="-vaapi_device /dev/dri/renderD128 -c:v h264_vaapi -b:v $BITRATE"
            ;;
        libx264)
            ENCODER_OPTS="-c:v libx264 -preset $PRESET -crf 18 -maxrate $BITRATE -bufsize 80M"
            ;;
    esac

    # Start ffmpeg in background
    ffmpeg -y \
        -f x11grab \
        -framerate $FRAMERATE \
        -video_size ${WIDTH}x${HEIGHT} \
        -i $DISPLAY \
        $ENCODER_OPTS \
        -pix_fmt yuv420p \
        "$OUTPUT_FILE" \
        </dev/null &>/dev/null &

    FFMPEG_PID=$!
    echo $FFMPEG_PID > "$PID_FILE"

    # Save recording info
    echo "START_TIME=$(date +%s)" > "$INFO_FILE"
    echo "OUTPUT_FILE=$OUTPUT_FILE" >> "$INFO_FILE"
    echo "RESOLUTION=$RESOLUTION" >> "$INFO_FILE"
    echo "FRAMERATE=$FRAMERATE" >> "$INFO_FILE"
    echo "ENCODER=$ENCODER" >> "$INFO_FILE"

    echo "Recording started: $OUTPUT_FILE"
    echo "PID: $FFMPEG_PID"
}

stop_recording() {
    if [ ! -f "$PID_FILE" ]; then
        echo "No recording in progress"
        exit 1
    fi

    PID=$(cat "$PID_FILE")

    # Send SIGINT to ffmpeg for graceful stop
    kill -INT $PID 2>/dev/null || true

    # Wait for process to finish
    for i in {1..30}; do
        if ! kill -0 $PID 2>/dev/null; then
            break
        fi
        sleep 0.5
    done

    # Force kill if still running
    kill -9 $PID 2>/dev/null || true

    # Load recording info
    source "$INFO_FILE"

    # Calculate duration
    END_TIME=$(date +%s)
    DURATION=$((END_TIME - START_TIME))

    # Cleanup
    rm -f "$PID_FILE" "$INFO_FILE"

    echo "Recording stopped"
    echo "File: $OUTPUT_FILE"
    echo "Duration: ${DURATION}s"

    # Output JSON for easy parsing
    echo "{\"success\": true, \"path\": \"$OUTPUT_FILE\", \"duration\": $DURATION}"
}

status() {
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        if kill -0 $PID 2>/dev/null; then
            source "$INFO_FILE"
            CURRENT_TIME=$(date +%s)
            DURATION=$((CURRENT_TIME - START_TIME))
            echo "{\"recording\": true, \"duration\": $DURATION, \"file\": \"$OUTPUT_FILE\"}"
        else
            rm -f "$PID_FILE" "$INFO_FILE"
            echo "{\"recording\": false}"
        fi
    else
        echo "{\"recording\": false}"
    fi
}

screenshot() {
    OUTPUT_FILE="${OUTPUT_DIR}/screenshot_$(date +%Y%m%d_%H%M%S).png"

    ffmpeg -y \
        -f x11grab \
        -video_size ${WIDTH}x${HEIGHT} \
        -i $DISPLAY \
        -vframes 1 \
        "$OUTPUT_FILE" \
        </dev/null &>/dev/null

    echo "{\"success\": true, \"path\": \"$OUTPUT_FILE\"}"
}

case "$1" in
    start)
        start_recording
        ;;
    stop)
        stop_recording
        ;;
    status)
        status
        ;;
    screenshot)
        screenshot
        ;;
    *)
        echo "Usage: $0 {start|stop|status|screenshot}"
        exit 1
        ;;
esac

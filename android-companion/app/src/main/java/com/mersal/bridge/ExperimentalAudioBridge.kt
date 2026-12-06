package com.mersal.bridge

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.util.Base64
import android.util.Log
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * EXPERIMENTAL Android 12 Speakerphone + Microphone Acoustic Audio Bridge.
 *
 * Android 12 blocks regular (unrooted) apps from reading VOICE_CALL / VOICE_DOWNLINK
 * or injecting PCM directly into VOICE_UPLINK.
 *
 * This bridge captures microphone audio via AudioRecord (16kHz mono PCM16) while the
 * call is routed to speakerphone, and plays Gemini Live audio (24kHz mono PCM16)
 * on a dedicated playback thread backed by a bounded queue so OkHttp WebSocket callbacks
 * never block on AudioTrack.write().
 */
class ExperimentalAudioBridge(
    private val onMicPcm16kChunk: (base64Pcm16k: String) -> Unit
) {
    companion object {
        private const val TAG = "MersalAudioBridge"
        private const val IN_SAMPLE_RATE = 16000
        private const val OUT_SAMPLE_RATE = 24000
        private const val MAX_QUEUED_CHUNKS = 48
    }

    private val running = AtomicBoolean(false)
    private val agentSpeakingUntilMs = AtomicLong(0L)
    private val playbackEpoch = AtomicLong(0L)
    private val playbackQueue = LinkedBlockingDeque<QueuedAudioFrame>(MAX_QUEUED_CHUNKS)
    private val trackLock = Any()

    private data class QueuedAudioFrame(
        val epoch: Long,
        val pcmBytes: ByteArray
    )

    private var audioRecord: AudioRecord? = null
    private var audioTrack: AudioTrack? = null
    private var echoCanceler: AcousticEchoCanceler? = null
    private var noiseSuppressor: NoiseSuppressor? = null
    private var captureThread: Thread? = null
    private var playbackThread: Thread? = null

    @SuppressLint("MissingPermission")
    fun start() {
        if (running.getAndSet(true)) return
        playbackQueue.clear()
        agentSpeakingUntilMs.set(0L)
        playbackEpoch.incrementAndGet()

        try {
            val minInBuf = AudioRecord.getMinBufferSize(
                IN_SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            ).coerceAtLeast(3200)

            val recorder = AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                IN_SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minInBuf * 2
            )
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                throw IllegalStateException("AudioRecord failed to initialize")
            }

            if (AcousticEchoCanceler.isAvailable()) {
                echoCanceler = AcousticEchoCanceler.create(recorder.audioSessionId)?.apply {
                    enabled = true
                }
            }
            if (NoiseSuppressor.isAvailable()) {
                noiseSuppressor = NoiseSuppressor.create(recorder.audioSessionId)?.apply {
                    enabled = true
                }
            }

            val minOutBuf = AudioTrack.getMinBufferSize(
                OUT_SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            ).coerceAtLeast(4800)

            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(OUT_SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(minOutBuf * 2)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()

            if (track.state != AudioTrack.STATE_INITIALIZED) {
                track.release()
                recorder.release()
                throw IllegalStateException("AudioTrack failed to initialize")
            }

            audioRecord = recorder
            audioTrack = track

            track.play()
            recorder.startRecording()

            captureThread = Thread({
                val frameBytes = 1280 // 40ms @ 16kHz mono PCM16
                val buf = ByteArray(frameBytes)
                while (running.get()) {
                    val read = recorder.read(buf, 0, buf.size)
                    if (read > 0) {
                        if (System.currentTimeMillis() < agentSpeakingUntilMs.get()) {
                            continue
                        }
                        val b64 = Base64.encodeToString(buf, 0, read, Base64.NO_WRAP)
                        onMicPcm16kChunk(b64)
                    } else if (read < 0) {
                        break
                    }
                }
            }, "MersalMicCapture").apply { start() }

            playbackThread = Thread({
                while (running.get()) {
                    try {
                        val frame = playbackQueue.poll(120, TimeUnit.MILLISECONDS) ?: continue
                        if (!running.get() || frame.epoch != playbackEpoch.get()) {
                            continue
                        }
                        val bytes = frame.pcmBytes
                        val durationMs = (bytes.size / 48L).coerceAtLeast(20L)
                        val targetEnd = System.currentTimeMillis() + durationMs + 260L
                        val prev = agentSpeakingUntilMs.get()
                        if (targetEnd > prev) {
                            agentSpeakingUntilMs.set(targetEnd)
                        }

                        val activeTrack = synchronized(trackLock) { audioTrack } ?: continue
                        if (!running.get() || frame.epoch != playbackEpoch.get()) {
                            continue
                        }
                        var offset = 0
                        while (offset < bytes.size && running.get() && frame.epoch == playbackEpoch.get()) {
                            val written = activeTrack.write(bytes, offset, bytes.size - offset)
                            if (written <= 0) break
                            offset += written
                        }
                    } catch (_: InterruptedException) {
                        if (!running.get()) break
                    } catch (err: Exception) {
                        Log.e(TAG, "Playback loop error", err)
                    }
                }
            }, "MersalAudioPlayback").apply { start() }
        } catch (err: Exception) {
            Log.e(TAG, "Failed to start experimental audio bridge", err)
            stop()
        }
    }

    /**
     * Non-blocking enqueue called from WebSocket callback thread.
     * Drops oldest buffered frame on queue overflow instead of stalling network I/O.
     */
    fun playPcm24kBase64(pcm24kBase64: String) {
        if (!running.get() || audioTrack == null) return
        try {
            val bytes = Base64.decode(pcm24kBase64, Base64.NO_WRAP)
            if (bytes.isEmpty()) return
            val frame = QueuedAudioFrame(epoch = playbackEpoch.get(), pcmBytes = bytes)
            while (!playbackQueue.offerLast(frame)) {
                playbackQueue.pollFirst()
            }
        } catch (err: Exception) {
            Log.e(TAG, "Failed to decode PCM24k audio chunk", err)
        }
    }

    fun interruptPlayback() {
        playbackEpoch.incrementAndGet()
        agentSpeakingUntilMs.set(0L)
        playbackQueue.clear()
        synchronized(trackLock) {
            val track = audioTrack ?: return
            try {
                if (track.state == AudioTrack.STATE_INITIALIZED) {
                    track.pause()
                    track.flush()
                    if (running.get()) {
                        track.play()
                    }
                }
            } catch (_: Exception) {
                // ignore interrupted flush
            }
        }
    }

    fun stop() {
        if (!running.getAndSet(false)) return
        playbackEpoch.incrementAndGet()
        agentSpeakingUntilMs.set(0L)
        playbackQueue.clear()

        synchronized(trackLock) {
            try {
                audioTrack?.pause()
                audioTrack?.flush()
                audioTrack?.stop()
                audioTrack?.release()
            } catch (_: Exception) {
            }
            audioTrack = null
        }

        try {
            audioRecord?.stop()
        } catch (_: Exception) {
        }

        playbackThread?.interrupt()
        try {
            captureThread?.join(350)
        } catch (_: Exception) {
        }
        try {
            playbackThread?.join(350)
        } catch (_: Exception) {
        }
        captureThread = null
        playbackThread = null

        try {
            echoCanceler?.release()
        } catch (_: Exception) {
        }
        echoCanceler = null

        try {
            noiseSuppressor?.release()
        } catch (_: Exception) {
        }
        noiseSuppressor = null

        try {
            audioRecord?.release()
        } catch (_: Exception) {
        }
        audioRecord = null
    }
}

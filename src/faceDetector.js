import * as faceapi from '@vladmandic/face-api'

export async function loadModels() {
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri('/models'),
    faceapi.nets.faceExpressionNet.loadFromUri('/models'),
    faceapi.nets.ageGenderNet.loadFromUri('/models'),
  ])
}

export async function startCamera(videoEl) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: 'user',
      width: { ideal: 640 },
      height: { ideal: 480 },
    },
  })

  videoEl.srcObject = stream
  await videoEl.play()
  return stream
}

export async function detectOnce(videoEl) {
  if (videoEl.readyState < 2) return null

  const results = await faceapi
    .detectAllFaces(
      videoEl,
      new faceapi.TinyFaceDetectorOptions({
        inputSize: 320,
        scoreThreshold: 0.4,
      }),
    )
    .withFaceExpressions()
    .withAgeAndGender()

  if (results.length === 0) return null
  const largest = results.reduce((largestResult, result) =>
    result.detection.box.width * result.detection.box.height
      > largestResult.detection.box.width * largestResult.detection.box.height
      ? result
      : largestResult,
  )
  largest.faceCount = results.length
  return largest
}

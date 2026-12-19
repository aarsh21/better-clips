export const sampleName = "Sunset sprint.mp4"
export const sampleUrl = "/home/coast.mp4"

// Static hosting can return a whole MP4 for range requests. A local blob
// keeps the replay seekable on those hosts, just like an imported clip.
export async function loadSample() {
  const response = await fetch(sampleUrl)

  if (
    !response.ok ||
    !response.headers.get("Content-Type")?.startsWith("video/mp4")
  )
    throw new Error("Sample unavailable")

  return new File([await response.blob()], sampleName, { type: "video/mp4" })
}

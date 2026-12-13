# VideoLingo

Transcribe a recording with timing information, proofread bilingual subtitles, or dub a video. The browser and Windows desktop app work on the same projects stored on your PC.

## Make your first transcript

1. Open Nimi Home and VideoLingo on your PC. From a browser or Android device, sign in with the same Nimi account and connect to this computer.
2. Use the **Nimi** button at the edge of the window to choose a transcription model with word timestamps. Import a video or recording. Under **Subtitle settings**, leave recognition on automatic detection or choose the language spoken. Open **Individual processing steps and details** and select **Start transcription**.
3. Review the words and detected language. Select `transcript.txt` to save the text, or export a worksheet to inspect the timing. Check proper names, similar-sounding words and sentence breaks.

To translate, choose a target language in **Subtitle settings**. You can add a style such as “short, conversational sentences” and a glossary. Starting a task saves these choices. Batches keep the settings you queued. Recognition and sentence splitting depend on the languages supported by the selected models.

| Task | What you need | What you get |
| --- | --- | --- |
| Transcribe speech | A working speech transcription model | Transcript, detected language and timing data |
| Translate and subtitle | A text generation model and either timed source subtitles or language analysis for the spoken language | Bilingual cues for review, SRT files or a subtitled video |
| Dub a video | Vocal separation and speech synthesis. Reference voices also require a compatible voice creation model and a recording you have permission to use. | A dubbed audio track and a mixed video |

## Use an existing subtitle file

Import the video or audio, choose the spoken language and target language in **Subtitle settings**, then open **Already have timed source subtitles?**. Select a UTF-8 SRT file (up to 256 KiB) with consecutive, non-overlapping cues within the recording. Start subtitle processing. VideoLingo uses your cue times and text instead of transcribing and splitting again. It keeps any existing transcript. To replace subtitles after translation, start a new project so your edits stay safe.

For automatic splitting, select the language analysis model in Nimi Center. If using local analysis, enable a model for the spoken language in **Nimi Home → AI Capabilities → Language analysis**. A downloaded model still needs to be enabled.

If language analysis is unavailable, you can still transcribe and export text or proofread a project that already has subtitles. Media and projects stay on the PC. Browser exports save on the device you are using. A cloud model receives the audio or text required for its task and may incur charges.

After a disconnection, keep VideoLingo open on the PC and use the connection control to reconnect. Signing out clears unsaved input from the current view. Saved projects remain available when you return. For help, send the failed stage and its message to [VideoLingo support](https://github.com/nimiplatform/VideoLingo/issues). Remove private material before sharing.

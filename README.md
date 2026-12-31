# PROTUBE

**It is created by a slop generator to get rid of forced slop. Used FREE plan.**
**You are free to share with your friends.**
**It is not collecting anything.**


A Chrome + Firefox extension that makes YouTube search better:

- **Date range**: search only between two dates (From / To are both inclusive). YouTube's own Filters and chips still work alongside.
- **Sorting**: Relevance (YouTube default), Newest → oldest, or Oldest → newest.
- **Video length**: hide videos shorter or longer than the minutes you choose.
- **Minimum views**: hide videos with fewer views than the number you choose (live streams and premieres are never hidden by this).
- **Hide Shorts**: removes single Shorts and Shorts shelves from results.
- **Hide clutter**: removes "People also watched", "For you", "Previously watched", "Searches related to", news and post shelves, and sponsored ad tiles.
- **Works beyond search**: Shorts, clutter, AI, length and blocked-channel filters also apply to the **home page** and the **"Up next" sidebar** (each can be turned off in settings).
- **Pinned bar**: the PROTUBE bar stays visible under YouTube's top bar while you scroll (on by default, untick "📌 Pin bar" to turn it off).
- **Tooltips everywhere**: hover over any control in the bar or the settings to see what it does.
- **Hide AI content**: hides results whose title, channel name, video description **or channel description** match an editable keyword list. Channel descriptions shown in channel search results are used directly; for other videos the extension looks up the channel's description in the background (2 at a time, remembered for 14 days). This can be turned off in settings.
- **Blocked channels**: a saved list of channels that never appear in your results. Add them with the "⊘ Block" button that shows when you hover a result, or type names/@handles/URLs in the settings.

- **Sponsor skipping**: while you watch, sponsored parts are skipped automatically as soon as the playhead reaches them. They're shown as green marks on the progress bar, and a small "Skipped sponsor · Undo" message lets you go back.

Everything runs locally in your browser. Settings are saved with the browser's own sync storage, and no data is sent anywhere.

## Install in Chrome

1. Unzip `protube.zip.
2. Open this on your browser. Just copy and paste into your address bar. `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder. 
5. Pin the extension from the puzzle-piece menu if you want quick access to its settings.

IMPORTANT: Chrome keeps it installed across restarts. Don't delete or move the folder afterwards.
Since it's not and official extension, place it somewhere you will never move or delete it.
## Install in Firefox

Use **`protube-firefox.zip`**. Firefox and Chrome need slightly different settings files, so each browser has its own package.

**Quick test (removed when Firefox restarts):**
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and pick `protube-firefox.zip` (or `manifest.json` inside the unzipped folder).

**Permanent install:** Firefox only permanently installs signed add-ons. Two options:
- Sign it for free as an *unlisted* add-on at https://addons.mozilla.org/developers/ ("Submit a New Add-on" → "On your own"). Upload the zip, download the signed `.xpi`, and drag it into Firefox.
- Or use Firefox Developer Edition / Nightly, set `xpinstall.signatures.required` to `false` in `about:config`, then install the zip from `about:addons` → gear icon → "Install Add-on From File…".

If the bar doesn't appear on YouTube in Firefox, or sponsors aren't skipped, open `about:addons` → PROTUBE → **Permissions** and allow both youtube.com and sponsor.ajay.app.

## How to use

Search on YouTube as usual. A **PROTUBE** bar appears above the results:

| Control | What it does |
|---|---|
| From / To + **Apply dates** | Re-runs the search for that period. It adds `after:` / `before:` to the query, which you'll see in the search box. |
| **Clear** | Removes the date range. |
| **Keep for new searches** | Adds the saved date range to every new search automatically. |
| **Sort** | *Newest → oldest* uses YouTube's own "upload date" sort. *Oldest → newest* re-orders the results that are loaded (see notes). |
| **Length** min – max | Hide videos shorter/longer than these minutes. Leave a box empty for no limit. Live streams are never hidden by this. |
| **Min views** | Hide videos with fewer views than this number. Empty = no limit. |
| **Hide Shorts / Hide AI / Hide clutter** | Turn the filters on/off instantly. |
| **📌 Pin bar** | Keep the bar visible while scrolling. |
| **Blocked channels** | Opens the list where you can add or remove channels. |
| **Show hidden** | Shows hidden results faded, with the reason, so you can check the filters aren't too aggressive. |

The toolbar icon opens the full settings, including the AI keyword list.

## Sponsor skipping

Segments come from two places:

1. **SponsorBlock** (sponsor.ajay.app), a free community database where viewers mark the start and end of sponsor reads. Popular videos are usually covered within hours of upload. Small channels may not be. For privacy, the extension sends only the first 4 characters of a hash of the video ID, never the ID itself or anything about you.
2. **The video's chapters.** If the creator named a chapter "Sponsor", "Ad break" and so on, that whole chapter is skipped.

In settings you can also skip self-promotion, "like & subscribe" reminders, intros and outros (SponsorBlock categories). The colours on the progress bar match: green sponsor, yellow self-promotion, purple reminders, cyan intro, blue outro.

It never acts while a YouTube ad is playing. If you click Undo, that segment isn't skipped again for the rest of the video.

## Good to know

- **Oldest → newest**: YouTube has no "oldest first" option, so the extension re-orders the results already on the page by their age ("11y ago", "3 weeks ago" …). More load as you scroll, and the order updates. Combine it with a date range for the best results.
- **Dates on cards are approximate** ("2 years ago"), so sorting inside the same unit (e.g. two videos both "2y ago") keeps YouTube's order. The date-range filter itself is done by YouTube and is exact.
- **What the AI filter reads**, in order: the title, channel name and description preview on the result card; the video's full description and tags; YouTube's own "Altered or synthetic content" label (shown on the video page, never in search results); and the channel's description (from channel results in your search, or from the channel's page). "Show hidden" tells you which one matched: *AI content*, *AI description*, *AI label* or *AI channel*.
- **Video look-ups** load each result's video page once in the background, two at a time, and remember the answer for 14 days, so repeat searches are instant. Turn it off in settings if you want less data use.
- **Channel look-ups** load each new channel's page once in the background (only the top part of the page is read). Results from an AI channel may disappear a second or two after the page loads. If YouTube starts refusing requests, the extension pauses look-ups for 2 minutes.
- **AI detection is keyword-based, plus YouTube's label.** A video is only caught if its creator ticked YouTube's AI disclosure, or AI is mentioned in its title, tags, description or channel description. Videos that hide it completely can't be detected. Edit the keyword list in settings to make it stricter or looser (e.g. add `ai` alone to hide anything about AI at all).
- Works with YouTube in **English and Turkish**. Other interface languages still filter Shorts, channels and AI keywords, but sorting needs dates in English or Turkish.
- If YouTube redesigns its search page, parts may stop working until the selectors in `src/content.js` are updated.

## Files

```
manifest.json      extension manifest (Manifest V3, Chrome + Firefox)
src/shared.js      settings + helpers
src/content.js     runs on youtube.com: toolbar, filtering, sorting
src/content.css    styles for the toolbar, hidden results, sponsor marks
src/skip.js        runs on video pages: finds and skips sponsored parts
src/bg.js          background worker that asks SponsorBlock for segments
popup/             settings page (toolbar popup + options page)
icons/             extension icons
```

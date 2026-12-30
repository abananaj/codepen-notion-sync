# CodePen → Notion sync
 
A Node.js script that keeps a Notion database up to date with your CodePen pens and collections, using the CodePen REST API (v2) and the Notion API.
 
## What it does
 
- **Pens:** syncs title, CodePen ID, editor URL, description, created and updated dates, and a screenshot.
- **Collections:** syncs the same text and date fields, and links each collection to its pens with a Notion relation.
- **Screenshots:** links CodePen's own image for V2 pens. Classic pen screenshots sit behind a browser check that Notion can't pass, so the script renders those pens locally with Playwright (compiling Sass first) and uploads the image to Notion.
- **Safe to re-run:** unchanged items are skipped. Nothing is deleted from Notion.
 
## Requirements
 
- Node.js 20.19 or later
- A CodePen API key (CodePen → Settings → API)
- A Notion internal integration with read, insert and update content access
 
## Notion database
 
Create a database with these properties, spelled exactly as shown, and connect your integration to it.
 
| Property      | Type                              |
| ------------- | --------------------------------- |
| `Name`        | Title                             |
| `Select`      | Select (`Pen`, `Collection`)      |
| `ID`          | Text                              |
| `URL`         | URL                               |
| `Description` | Text                              |
| `Created`     | Date                              |
| `Updated`     | Date                              |
| `Screenshot`  | Files & media                     |
| `Pens`        | Relation (to this same database)  |
 
## Setup
 
```sh
npm install
npx playwright install chromium
cp .env.example .env
```
 
Then fill in `.env`:
 
| Variable                | Value                                    |
| ----------------------- | ---------------------------------------- |
| `CODEPEN_API_KEY`       | Your CodePen API key                     |
| `NOTION_TOKEN`          | Your Notion integration secret           |
| `NOTION_DATA_SOURCE_ID` | The data source ID of your database      |
 
## Usage
 
Preview the changes first, without writing to Notion:
 
```sh
npm run sync:dry
npm run sync:collections:dry
```
 
Then sync:
 
```sh
npm run sync               # pens
npm run sync:collections   # collections (run after pens)
npm run sync:all           # both, in order
```
 
To try a small batch, add a limit:
 
```sh
npm run sync -- --limit=3
```
 
## Limitations
 
- Items deleted on CodePen stay in Notion.
- Tags are not synced.
- Each collection links at most 100 pens.
- Descriptions are cut off at 2,000 characters.
- Local screenshots may look different from CodePen if a pen uses a preprocessor other than Sass.
 
## A note on screenshots
 
Rendering a Classic pen runs its JavaScript in a headless browser on your machine. Only sync pens whose code you trust.
 

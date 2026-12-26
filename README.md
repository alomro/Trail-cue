# Trail Cue

A small web app for mountain biking on any trail. Load a trail's GPX file and your phone's GPS follows you along it, with spoken and on-screen turn cues relative to the way you're riding ("In 250 feet, keep right at the fork", "Turn left onto Aqua").

It is plain HTML and JavaScript with no build step and no server code, so it can be hosted on GitHub Pages. Phone GPS in a browser needs an https address, which Pages provides.

## What it does

- Opens any GPX file (tracks or routes). Waypoints in the file become cues, with their names spoken.
- Adds automatic cues for sharp bends and for places where the route crosses or rejoins itself, such as forks on a loop. You choose how many: off, big turns only, normal, or every bend.
- Follows your GPS live, shows the next cue with a countdown, and speaks each turn twice: a warning ahead and again when you reach it.
- Warns when you leave the trail ("Off route. The trail is 100 feet to your left") and when you ride the route backward.
- Rides a trail as recorded or reversed.
- **Mark** during a ride saves a spot (roots, a fork, a steep drop) as a cue for next time.
- **Cues** lets you rename, move, retype or delete any cue. Edits are saved on the phone per trail and direction.
- **Save GPX with cues** exports the trail with your cues as waypoints, to keep or share.
- **Preview ride** plays the trail at home with a pretend rider so you can hear the cues. "Wander off" shows the off-route warning.
- Shows satellite imagery under the trail (USGS The National Map orthoimagery, a free public-domain US government service). The imagery needs a signal; **Save map for offline** stores it on the phone for one trail. The trail line, cues and voice work without a signal either way. Settings › Map switches to the plain dark map.
- Works offline after the first visit, and can be added to the Home Screen.

A sample, `samples/memorial-park-easy-loop.gpx`, is the 2.3 mile Memorial Park (Houston) easy loop: Red, Purple, RC Connector and Aqua, turning back before Roller Coaster East.

`samples/brazos-river-park.gpx` is a 4.8 mile ride at Brazos River Park in Sugar Land, with Tower Loop and Missing Link marked (names matched from Trailforks trailhead points).

## On the trail (iPhone)

1. Open the site in Safari, tap **Start ride**, and allow location (Precise Location on).
2. Keep the screen on. Safari stops GPS when the phone locks. The app asks the phone to stay awake; setting Auto-Lock to Never for the ride also works.
3. Turn the volume up.

If location was refused: Settings › Privacy & Security › Location Services › Safari Websites › While Using.

## Getting GPX files

- Strava: on strava.com, open an activity or route, then Export GPX.
- Trailforks, AllTrails and MTB Project offer GPX downloads for many trails.
- Save the file to Files on the iPhone, then use **Open a GPX file**.

## Hosting on GitHub Pages

1. Make a repository and upload these files to its main branch.
2. Settings › Pages › Deploy from a branch › main, folder `/ (root)`.
3. The site appears at `https://<your-user>.github.io/<repository>/`.

On a free GitHub account, Pages sites and their repositories are public.

## Tests

```
node tests/test.js
```

Runs the cue logic on the sample with simulated GPS noise: every cue is spoken once, off-route and wrong-way warnings fire when they should, the reversed route works, and GPX export round-trips.

GPX lines are only as good as the recording. Watch the trail, not the screen.

Trail status links are built in for Memorial Park, Brazos River Park, Cypresswood (Collins Park), the Cypress Creek trails and Rocky Hill Ranch. Open any trail's GPX near one of them and the link shows under the map.

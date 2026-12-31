<a name="performance"></a>

<h1 align="center">Performance</h1>

<h3 align="center">Drag timer, dyno, data logger, G-force, ethanol and live engine gauges, in one app for BMW iDrive 7.</h3>

<p align="center">
  <img src="docs/media/performance/home.gif" alt="Performance home screen: live values along the top, best 0-60, quarter mile and 60-130, wheel power with its curve, and a card for each other tool" width="100%">
</p>

<p align="center">
  <b><a href="#install">Install</a></b> &nbsp;·&nbsp;
  <b><a href="#whats-in-it">What's in it</a></b> &nbsp;·&nbsp;
  <b><a href="#log-a-pull-for-your-tuner">Logging</a></b> &nbsp;·&nbsp;
  <b><a href="#bring-over-your-old-history">Old history</a></b> &nbsp;·&nbsp;
  <b><a href="#good-to-know">Good to know</a></b> &nbsp;·&nbsp;
  <b><a href="#garage">Garage</a></b> &nbsp;·&nbsp;
  <b><a href="#credits">Credits</a></b>
</p>

Two apps for the BMW iDrive 7 screen: **Performance**, for going fast, and **[Garage](#garage)**, for looking after the car: faults, the
battery, services and warm-up. They share one look and one set of units.

> **Built on the work of [cauliflowermossgrape](https://github.com/cauliflowermossgrape/idrive7-apps) and contributors.** Both apps are made from apps of
> their project, **[idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps)**. Want Redline, Doom, Live Data, Ambient config or any of the
> others? Get them there. See [Credits](#credits).

> **Use it at your own risk.** This is an unofficial hobby project, not affiliated with or endorsed by BMW AG. You are
> changing your own head unit. Use it on a closed track or with the car parked, and keep your eyes on the road.
> Both apps are new and have run in very few cars, so check their numbers before you rely on them.

## Install

You need a BMW with iDrive 7 (MGU) that already has root SSH and the
[MGU Store](https://github.com/robertnisipeanu/mgu-store) on it. Do this with the car parked.

1. In the MGU Store, open **Settings → Add source**.
2. Enter `venzr/idrive7-apps-venzr`, branch `main`.
3. Install **Performance**, **Garage** or both. The car builds each app itself, so give it a few minutes.

To update later, refresh the source and update the app in the Store. Updating keeps your runs. Uninstalling may not.

## What's in it

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/performance/launch.gif" alt="Launch page" width="100%"><br><b>Launch and Rolling</b><br><sub>0-60, 0-100, 1/8 and 1/4 mile with trap speeds; rolling 60-130 and 130-160 mph. Best times and history, with downhill runs kept out of the bests.</sub></td>
<td width="50%" valign="top"><img src="docs/media/performance/dyno.gif" alt="Dyno page" width="100%"><br><b>Dyno</b><br><sub>Power and torque curves from a full-throttle pull, at the wheels (whp, wtq) or the crank. Saved pulls to compare.</sub></td>
</tr>
<tr>
<td valign="top"><img src="docs/media/performance/logger.gif" alt="Logger recording a pull" width="100%"><br><b>Logger</b><br><sub>Records boost, timing, knock, AFR, fuel pressures and more as a CSV for <a href="https://datazap.me">Datazap</a>. Send it to your phone with a QR code, or copy it to a USB stick.</sub></td>
<td valign="top"><img src="docs/media/performance/gforce.gif" alt="G-Force page" width="100%"><br><b>G-Force</b><br><sub>Live grip in every direction, peaks for this drive and all-time records.</sub></td>
</tr>
<tr>
<td valign="top"><img src="docs/media/performance/replay.gif" alt="Replay page" width="100%"><br><b>Recorder and Replay</b><br><sub>Can keep the last minute of driving, save it on a hard stop or at full power, and play it back. Off until you turn it on.</sub></td>
<td valign="top"><img src="docs/media/performance/ethanol.gif" alt="Ethanol page" width="100%"><br><b>Ethanol</b><br><sub>Ethanol content, tank and history, plus a pre-pull check, a pull check and how much ethanol your stations' E85 really has.</sub></td>
</tr>
<tr>
<td valign="top"><img src="docs/media/performance/live-gauges.gif" alt="Live gauges page" width="100%"><br><b>Live: Gauges</b><br><sub>Tap the live bar on the home screen. Screens for Pull, Temps, Fuel and Daily, as gauges or round dials, each value with its lowest and highest. Change any gauge or make up to two screens of your own.</sub></td>
<td valign="top"><img src="docs/media/performance/live-cylinders.gif" alt="Live cylinders page" width="100%"><br><b>Live: Cylinders</b><br><sub>Misfires of each cylinder this drive, timing of each cylinder and knock.</sub></td>
</tr>
<tr>
<td valign="top"><img src="docs/media/performance/live-values.gif" alt="All values: a list in groups, and finding one by its first letters" width="100%"><br><b>Live: All values</b><br><sub>128 values in 12 groups: engine, temperatures, oil, fuel, knock, tires and more. Find one by its first letters, star it, see its last 5 minutes or add it to your gauges.</sub></td>
<td valign="top"><img src="docs/media/performance/fill-up.gif" alt="Fill-up page" width="100%"><br><b>Fill-up</b><br><sub>How many gallons of E85 and pump gas to add for the blend you want.</sub></td>
</tr>
<tr>
<td valign="top"><img src="docs/media/performance/compare.gif" alt="Two dyno pulls compared, with the power gained" width="100%"><br><b>Compare</b><br><sub>Two runs or two pulls side by side, before and after a tune or a part, with what you gained and a warning when they don't compare fairly.</sub></td>
<td valign="top"><img src="docs/media/performance/run-details.gif" alt="Details of a saved launch" width="100%"><br><b>Run details</b><br><sub>Every run keeps the intake air, ethanol, outside temperature and tune it was made with.</sub></td>
</tr>
</table>

<sub>Recorded in a simulated car with sample data; the white dot is a finger. The simulated car answers faster than a real one, and Replay is sped up.</sub>

- **US units by default:** mph, feet, °F, psi, gallons, whp and wtq, 12-hour times and MM/DD/YYYY dates. *Settings → Units*
  switches speeds, temperatures, pressures and dates to metric. Power, torque, distance and fuel volume have their own settings.
- **Set your car's weight** (Dyno → Settings), with you and fuel in it. The dyno's numbers depend on it.
- **Your tune** (Ethanol → Sensor): MHD, bootmod3 or other. Whether a car reports its ethanol content depends on the
  car and the tune. If yours doesn't, you can set it by hand.

## Log a pull for your tuner

<p align="center"><img src="docs/media/performance/logger-qr.gif" alt="A saved log as a QR code on the car's screen" width="100%"></p>

1. Open **Logger** and press **Start** before your pull. *What to log* picks the values; the usual tuner set is on.
2. Press **Stop** after it. A QR code comes up.
3. Scan it with your phone's camera and open the link. Save the file there, then upload it at [datazap.me](https://datazap.me).

- One code holds a short log. From a longer one it holds the full throttle pulls, and the screen says so. The whole log
  stays under *Saved logs*, to copy to a USB stick (folder `Performance logs`).
- **Your log stays with you.** It is in the code itself. The page it opens ([`docs/log`](docs/log)) puts the file back
  together on your phone and doesn't send it anywhere.
- **How fast it logs depends on the car**, and the screen shows it. In the first car it was tried in, each request takes about half
  a second. In a simulated car as slow as that one, it writes about 1.3 lines a second with everything on and about 2 with eight
  values or fewer. That's enough to watch trends, but slow for judging a full pull.
- Boost, throttle, timing, knock retard, lambda and fuel pressure in a line are from the same moment. In a slow car the other values,
  such as each cylinder's timing, can be about 3 seconds older.
- **Direct engine link (beta)**, in the Logger's settings, asks the engine computer over the car's own network instead. It is off until
  you turn it on, only reads, and goes back to the usual way if it isn't quicker or stops answering. It wrote about 12 lines a second
  in the simulated car and **hasn't been tried in a real one yet**. Try it parked with the engine idling first.
- It logs each cylinder's timing and the average knock retard, but not each cylinder's timing correction.
- Logging goes on while you use the other pages. It stops by itself when the car is off, or after an hour.

<sub>The page is hosted with GitHub Pages from this repository's <code>docs</code> folder. In a fork, turn it on under
Settings → Pages (branch <code>main</code>, folder <code>/docs</code>) and change <code>PAGE</code> in <code>apps/venzr_performance/logqr.js</code>.</sub>

## Compare and share your runs

<p align="center"><img src="docs/media/performance/share.webp" alt="Results cards on the phone: a launch, a before and after, and a dyno pull" width="100%"></p>

1. Set the tune that's on the car: *Settings → Tune on the car* and *Tune version*, from Launch and Rolling or Dyno. Change it when you flash a new one.
2. Make your runs or pulls. Open **Compare** to see two of them side by side.
3. Press **Share** on a run, a pull or a comparison and scan the code. Your phone shows a card to save or post as a picture.

- Launches, rolling runs and revved-out pulls save by themselves. Ordinary driving isn't saved: a start slower than about 3.6 seconds
  to 30 mph and 10.5 seconds to 60 mph doesn't count as a launch. History keeps the last 40 runs and 20 pulls.
- Open a run or a pull and press **Delete** to remove just that one. Your next best time takes its place.
- The results are in the link itself. The page ([`docs/run`](docs/run)) doesn't send them anywhere. No location is in it.
- Runs saved before 1.7.0 have no intake air, ethanol or tune with them. What isn't known is left out.
- The dyno is an estimate. Compare pulls in the same gear, on the same road, with the same weight set.

## Bring over your old history

If you used the separate apps before, the Store item **Performance: bring over old history** copies their runs, pulls,
records, recordings, ethanol history and some settings into Performance.

1. Install Performance and **open it once**.
2. Install **Performance: bring over old history**.
3. Open Performance and stay on the home screen for about 30 seconds. It says what was added.

It runs once, with root access, because apps on the head unit can't read each other's files. It only reads the old apps'
files and never changes them. The code is in [`kit/history-import`](kit/history-import/import.sh).

> **Still being worked on.** It passes its tests in a simulated car, but the first try in a real one brought nothing over.
> Keep the old apps installed until you see your runs in Performance.

## Good to know

- **Reading only.** Performance never writes to a control unit. The Live and Ethanol pages stop asking the engine computer when
  you leave them. The home screen reads the intake air, ethanol content and fuel level while it shows, and the Logger reads while it records.
  The run and dyno pages read the intake air and ethanol while they show. With the engine off, these pages and the home screen ask the engine computer for nothing. All of it stops a minute after the car is locked. The drag timer reads the outside air pressure from it now and then, which you can turn off in its settings.
- **Engine support.** Knock and per-cylinder timing are read only from the DME8FF engine computers (G-series B48, B58, S58 and
  some V8s), where their meaning is known. Other engines get the standard OBD values. What a car
  doesn't answer says *not in this car*. Many of the values in *All values* have only been tried in the simulated car so far.
- **One app at a time.** Close Live Data, M Vitals and the old separate apps while you use Performance, so they don't all
  ask the engine computer at once. Garage can stay installed next to it.
- **Your data stays in the car.** Runs and fill-ups, including where you filled up, are saved in the app's own folder.
- **The font** is [Saira](https://fonts.google.com/specimen/Saira) (SIL Open Font License), not BMW's own.
- **"Demo" or "Sample data"** on a page means those numbers don't come from your car.

**Something wrong?** [Open an issue](https://github.com/venzr/idrive7-apps-venzr/issues) with your car's model and engine, your
tune and a photo of the screen. For ethanol, a photo of the Sensor page helps most.

---

<a name="garage"></a>

<h1 align="center">Garage</h1>

<h3 align="center">Fault scanner, 12 V battery health, your own service list and warm-up, in the same look.</h3>

<p align="center">
  <img src="docs/media/garage/home.gif" alt="Garage home screen: what needs attention, faults, battery health, the next service and warm-up" width="100%">
</p>

Install it from the same source, see [Install](#install).

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/garage/faults.gif" alt="Fault Scanner with three faults" width="100%"><br><b>Fault Scanner</b><br><sub>Asks every control unit for stored faults and shows them in words, with the date each was first found. Clear faults asks first, then scans again by itself and says what came back.</sub></td>
<td width="50%" valign="top"><img src="docs/media/garage/battery.gif" alt="Battery page: 91 % health and the last 30 starts" width="100%"><br><b>Battery</b><br><sub>The car's own health and charge numbers, the voltage after standing and the dip while starting, for every start.</sub></td>
</tr>
<tr>
<td valign="top"><img src="docs/media/garage/service.gif" alt="Service list with miles left for each item" width="100%"><br><b>Service</b><br><sub>Your own list: what is due next, in miles or by date. The car's mileage is read by itself.</sub></td>
<td valign="top"><img src="docs/media/garage/service-edit.gif" alt="Putting in an oil change: date, mileage and when to replace" width="100%"><br><b>Put in a service</b><br><sub>When it was done, at what mileage, and at what mileage or date it is due again.</sub></td>
</tr>
<tr>
<td valign="top"><img src="docs/media/garage/warmup.gif" alt="Warm-Up: not ready yet, minutes left, temperatures and a rev limit" width="100%"><br><b>Warm-Up</b><br><sub>Ready to drive hard or not yet: oil, coolant and transmission temperatures, about how many minutes are left, and an rpm to stay under until then. After hard driving it counts down a cool-down.</sub></td>
<td valign="top"><img src="docs/media/garage/drives.gif" alt="Drives: time, miles, top speed, oil temperatures and warm-up time of each drive" width="100%"><br><b>Drives</b><br><sub>Each drive is kept by itself: time, miles, top speed, oil at the start, hottest oil and how long it took to warm up. Revving too early and switching off without a cool-down are marked.</sub></td>
</tr>
</table>

<sub>Recorded in a simulated car with sample data; the white dot is a finger. The fault scan and the warm-up are sped up.</sub>

- **Clearing faults** erases the stored list, not the cause. It works with the ignition on and the car standing still. Some control units refuse
  while the engine runs. It is the only thing Garage ever changes in the car.
- **Scan with the ignition on.** With it off, most control units are asleep, and Garage says so.
- **Service is your own list.** It doesn't reset the car's service reminders. Those are shown on their own page.
- **The battery verdict is a guide**, made with general limits for 12 V batteries, not BMW's. A load test at a shop is the real answer. Health and charge
  need an engine computer that reports them (DME8FF). Others give the voltage only.
- **Warm-Up is advice, not BMW's limit.** The minutes and the cool-down are estimates. The temperatures it counts as ready, and the redline, are in
  Settings. The transmission temperature shows only on cars that give it.
- **It doesn't keep the car awake.** Garage takes a few readings around each start and then stops. Once the car is locked it asks for nothing. With the
  Battery page open and the engine running it reads every two seconds. Warm-Up uses what the car sends by itself, and asks only for the
  transmission temperature, every five seconds while its page is open and the engine runs.

The code is in [`apps/venzr_garage`](apps/venzr_garage), its licences in the [`NOTICE`](apps/venzr_garage/NOTICE).

---

## Credits

These two apps would not exist without **[idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps)** by
**[cauliflowermossgrape](https://github.com/cauliflowermossgrape)** and
[everyone who contributed to it](https://github.com/cauliflowermossgrape/idrive7-apps/graphs/contributors). The app kit they run on and most of what
they measure and read come from there. This repository is a fork of it.

| In these apps | Made from |
|---|---|
| Performance: Launch, Rolling | **Drag Timer** |
| Performance: Dyno | **Virtual Dyno** |
| Performance: G-Force, Recorder, Replay | **G-Force** |
| Performance: Ethanol, Fill-up | **Flex Fuel**, by [StepwiseCord804](https://github.com/StepwiseCord804) |
| Performance: Live, Logger | **Live Data** |
| Garage: Fault Scanner, Battery, Service | **Fault Scanner**, **Service** and **Live Data** |
| Garage: Warm-Up | **Warm-Up** |

- **The renderer** (`kit/renderd`) is [mgu-render](https://github.com/robertnisipeanu/mgu-store) by Robert Nisipeanu and IterioDev. The MGU Store is
  Robert Nisipeanu's.
- **Translations** in the kit: Simplified Chinese by [JackieZ123430](https://github.com/JackieZ123430) (小白151), see
  [`NOTICE.zh-CN.md`](NOTICE.zh-CN.md).
- **The font** is [Saira](https://github.com/Omnibus-Type/Saira) by Omnibus-Type.

**Licences.** The repository is under the [MIT licence](LICENSE), except the renderer in `kit/renderd` and the emulator's build of its draw engine
(`kit/emu/wasm`, `kit/emu/web/gfx`), which are GPL-3.0-or-later ([`kit/renderd/LICENSE`](kit/renderd/LICENSE)). The parts it took from the original
project's first renderer stay MIT too ([`LICENSE.mgu-renderd`](kit/renderd/LICENSE.mgu-renderd)), and the controller gate in `kit/renderd/inputgate` is MIT.
Each app's own notices: [Performance](apps/venzr_performance/NOTICE), [Garage](apps/venzr_garage/NOTICE).

**Building it yourself?** `python3 kit/tools/build.py venzr_garage`. You need BMW's SDK from your own head unit. The original project's
[guide](https://github.com/cauliflowermossgrape/idrive7-apps#readme) explains that, the app kit and how the head unit works.

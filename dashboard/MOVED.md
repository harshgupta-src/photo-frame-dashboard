# Moved to home-hq

This dashboard now lives in [harshgupta-src/home-hq](https://github.com/harshgupta-src/home-hq), with its
full history. This folder is the last copy from before the move and is no longer updated.

To switch a checkout (for example on the Mac that deploys):

```sh
git clone https://github.com/harshgupta-src/home-hq.git ~/code/home-hq
cp dashboard/.env.local ~/code/home-hq/
cp dashboard/worker/.dev.vars ~/code/home-hq/worker/ 2>/dev/null
cp -R dashboard/worker/data ~/code/home-hq/worker/ 2>/dev/null   # the walk graph, if you have one
cd ~/code/home-hq && npm ci
```

Then run `npm run deploy` and the scripts (`node worker/scripts/…`) from `~/code/home-hq` instead of
`dashboard/`, and point any launchd jobs or shortcuts that ran them from here at the new path.

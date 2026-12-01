"""Exercise the packaged menu or automatic updater in a temporary Zotero profile."""
import json
import os
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from threading import Thread
import time
import zipfile

binary, package = map(Path, sys.argv[1:3])
test_rate_limit = "--scholar-429" in sys.argv[3:]
test_automatic = "--automatic" in sys.argv[3:]
with tempfile.TemporaryDirectory(prefix="zotero-metrics-test-") as temp, ExitStack() as cleanup:
    base = Path(temp)
    profile, data, report = base / "profile", base / "library", base / "result.json"
    extensions = profile / "extensions"
    extensions.mkdir(parents=True)
    data.mkdir()
    with zipfile.ZipFile(str(package)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
    plugin_id = manifest["applications"]["zotero"]["id"]
    shutil.copyfile(str(package), str(extensions / (plugin_id + ".xpi")))
    probe_id = "metrics-test@example.invalid"
    manifest["applications"]["zotero"]["id"] = probe_id
    manifest["name"] = "Isolated metrics smoke test"
    script = """
function install(){} function uninstall(){} function shutdown(){}
function startup(){setTimeout(run,100);}
async function run(){
  const result = {};
  try {
    await Zotero.initializationPromise;
    if (Zotero.DataDirectory.dir !== DATA_DIR) throw Error("unexpected data directory");
    let menu;
    for (let i=0;i<100;i++){
      menu=Zotero.MenuManager._menuManager.getCustomMenuOptions('main/library/item')
        .flatMap(opt=>opt.menus).find(opt=>opt.l10nID===MENU_ID);
      if(menu) break;
      await Zotero.Promise.delay(250);
    }
    if(!menu) throw Error("metrics menu missing");
    const autoPref = 'extensions.zotero.gscc.useAutoCountUpdate';
    if (AUTO_TEST) {
      if (!Zotero.Prefs.get(autoPref, true)) throw Error("automatic update is not enabled by default");
      Zotero.Prefs.set(autoPref, false, true);
    }
    const item = new Zotero.Item('journalArticle');
    item.setField('title','Deep learning');
    item.setField('DOI','10.1038/nature14539');
    item.setField('ISSN','0028-0836');
    item.setField('extra','Original note');
    await item.saveTx();
    const columns = Zotero.ItemTreeManager.getCustomColumns('main', {pluginID:PLUGIN_ID});
    const column = key => columns.find(col=>col.dataKey.endsWith('-'+key));
    result.columns = columns.length;
    if (columns.length !== 2 || !column('gsccCount') || !column('quartile')) throw Error("unexpected plugin columns");
    result.quartileBeforeLookup = column('quartile').dataProvider(item);
    const win = Zotero.getMainWindow();
    result.label = column('quartile').label;
    if (result.label !== '期刊分区（SJR）' || column('gsccCount').label !== '引用次数') throw Error("missing localized label");
    if (AUTO_TEST) Zotero.Prefs.set(autoPref, true, true);
    else await menu.onCommand({target:win.document.documentElement},{items:[item]});
    for(let i=0;i<175 && !item.getField('extra').includes('ZM Metrics v1:');i++) await Zotero.Promise.delay(200);
    result.count = column('gsccCount').dataProvider(item);
    result.preserved = item.getField('extra').startsWith('Original note');
    const dbExtra = await Zotero.DB.valueQueryAsync('SELECT value FROM itemDataValues JOIN itemData USING(valueID) WHERE itemID=? AND fieldID=?',[item.id,Zotero.ItemFields.getID('extra')]);
    result.persisted = dbExtra === item.getField('extra');
    const section = Zotero.ItemPaneManager.customSectionData.options.find(s=>s.pluginID===PLUGIN_ID);
    const body=win.document.createElementNS('http://www.w3.org/1999/xhtml','div');
    section.onRender({body,doc:win.document,item});
    const detail = key => body.querySelector('[data-l10n-id="gscc-field-' + key + '"]')?.nextElementSibling?.textContent;
    result.source = detail('source');
    const displayedSource = result.source?.split(' ')[0];
    const sourceCount = detail(({OpenAlex:'openalex',Crossref:'crossref'})[displayedSource]);
    if (sourceCount?.split(' ')[0] !== result.count) throw Error("panel source and citation column disagree");
    result.panelHasCategory=body.textContent.includes('Multidisciplinary (Q1)');
    if (result.quartileBeforeLookup!=='Q1' || !(Number(result.count)>0) || !result.preserved || !result.persisted || !result.panelHasCategory) throw Error("metrics check failed");
    if (AUTO_TEST) {
      const checkpoint = () => JSON.parse(Zotero.Prefs.get('extensions.zotero.gscc.backgroundScan', true) || '{}');
      for(let i=0;i<100 && (!checkpoint().nextSweep || checkpoint().cursor < item.id);i++) await Zotero.Promise.delay(100);
      if (!checkpoint().nextSweep || checkpoint().cursor < item.id) throw Error("backlog scan did not finish");
      const added = new Zotero.Item('journalArticle');
      added.setField('title','Deep learning');
      added.setField('DOI','10.1038/nature14539');
      await added.saveTx();
      for(let i=0;i<175 && !added.getField('extra').includes('ZM Metrics v1:');i++) await Zotero.Promise.delay(200);
      result.newItemCount=column('gsccCount').dataProvider(added);
      if (!(Number(result.newItemCount)>0)) throw Error("new item did not update automatically");
    }
  }catch(error){result.error=String(error);result.stack=String(error.stack);}
  await Zotero.File.putContentsAsync(REPORT,JSON.stringify(result));
  Services.startup.quit(Services.startup.eAttemptQuit);
}
""".replace("DATA_DIR", json.dumps(str(data))).replace("PLUGIN_ID", json.dumps(plugin_id)).replace("REPORT", json.dumps(str(report))).replace("MENU_ID", json.dumps("gscc-menuitem" if test_rate_limit else "gscc-update")).replace("AUTO_TEST", json.dumps(test_automatic))
    with zipfile.ZipFile(str(extensions / (probe_id + ".xpi")), "w") as probe:
        probe.writestr("manifest.json", json.dumps(manifest))
        probe.writestr("bootstrap.js", script)
    prefs = {"extensions.zotero.dataDir": str(data), "extensions.zotero.useDataDir": True,
             "extensions.zotero.firstRun2": False, "extensions.zotero.firstRunGuidance": False,
             "extensions.zotero.httpServer.enabled": False, "extensions.autoDisableScopes": 0,
             "extensions.zoteroWinWordIntegration.skipInstallation": True,
             "extensions.zoteroMacWordIntegration.skipInstallation": True,
             "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
             "extensions.startupScanScopes": 15, "extensions.update.enabled": False,
             "app.update.enabled": False, "intl.locale.requested": "zh-CN"}
    if not test_automatic:
        prefs["extensions.zotero.gscc.useAutoCountUpdate"] = False
    if test_rate_limit:
        class RateLimited(BaseHTTPRequestHandler):
            def do_GET(self):
                self.server.requests += 1
                self.send_response(429)
                self.send_header("Retry-After", "120")
                self.end_headers()

            def log_message(self, *args):
                pass

        server = cleanup.enter_context(HTTPServer(("127.0.0.1", 0), RateLimited))
        server.requests = 0
        Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        prefs["extensions.zotero.gscc.defaultGsApiEndpoint"] = "http://127.0.0.1:%d/" % server.server_port
    (profile / "user.js").write_text("".join("user_pref(%s,%s);\n" % (json.dumps(k), json.dumps(v))
                                               for k, v in prefs.items()), encoding="utf-8")
    with (base / "run.log").open("wb") as log:
        proc = subprocess.Popen([str(binary), "-headless", "-no-remote", "-profile", str(profile), "-ZoteroDebugText"],
                                env=dict(os.environ, MOZ_HEADLESS="1"), stdout=log, stderr=subprocess.STDOUT,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            for _ in range(100):
                if report.exists() or proc.poll() is not None:
                    break
                time.sleep(1)
        finally:
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(timeout=10)
    if not report.exists() or "error" in json.loads(report.read_text(encoding="utf-8")):
        log_lines = (base / "run.log").read_text(encoding="utf-8", errors="replace").splitlines()
        print("\n".join(l for l in log_lines if any(w in l.lower() for w in
              ("error", "exception", "gscc", "metrics.js", "bootstrap.js", "metrics-test"))) [-6000:])
    if not report.exists():
        sys.exit("Profile exited without a result")
    result = json.loads(report.read_text(encoding="utf-8"))
    if test_rate_limit:
        result["scholarRequests"] = server.requests
        if server.requests != 1:
            result["error"] = "Expected one rate-limited Scholar request"
    print(json.dumps(result, ensure_ascii=True))
    sys.exit(int("error" in result))

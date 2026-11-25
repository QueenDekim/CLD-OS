// Run inside the owner's Nginx Proxy Manager container as Docker administrator.
// Use the installed NPM models and generator so the record also appears in the UI.
import db from '/app/db.js';
import ProxyHost from '/app/models/proxy_host.js';
import Certificate from '/app/models/certificate.js';
import User from '/app/models/user.js';
import hosts from '/app/internal/host.js';
import nginx from '/app/internal/nginx.js';

const [, , hostname, upstream, portText, certText, scheme = 'https'] = process.argv;
const port = Number(portText);
const certId = Number(certText);
if (!/^[a-z0-9.-]+$/.test(hostname ?? '') || !/^[a-z0-9.-]+$/.test(upstream ?? '') ||
  !Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(certId) || certId < 1 ||
  !['http', 'https'].includes(scheme)) {
  throw new Error('Usage: register-npm.mjs hostname upstream port certificate-id [http|https]');
}

const data = {
  domain_names: [hostname], forward_scheme: scheme, forward_host: upstream, forward_port: port,
  certificate_id: certId, ssl_forced: true, http2_support: true, allow_websocket_upgrade: scheme === 'https',
  caching_enabled: false, block_exploits: true, hsts_enabled: false, hsts_subdomains: false,
  access_list_id: 0, enabled: true, locations: [], advanced_config: 'client_max_body_size 8m;',
};

let inserted;
try {
  const before = await ProxyHost.query().where('is_deleted', 0);
  const existing = before.find(host => host.domain_names.includes(hostname));
  if (existing) {
    if (existing.forward_scheme === data.forward_scheme && existing.forward_host === upstream &&
      existing.forward_port === port && existing.certificate_id === certId && Boolean(existing.allow_websocket_upgrade) === data.allow_websocket_upgrade &&
      existing.ssl_forced && existing.enabled && existing.meta.nginx_online) {
      console.log(`Proxy host ${existing.id} already matches ${hostname}`);
    } else throw new Error(`Proxy host ${existing.id} already uses ${hostname}`);
  } else {
    if ((await hosts.isHostnameTaken(hostname)).is_taken) throw new Error(`Hostname already reserved: ${hostname}`);
    const certificate = await Certificate.query().findById(certId).where('is_deleted', 0);
    const owner = (await User.query().select('id', 'roles').where({ is_deleted: 0, is_disabled: 0 }).orderBy('id'))
      .find(account => account.roles.includes('admin'));
    if (!certificate || !owner) throw new Error('NPM certificate or active administrator missing');
    await nginx.test();
    inserted = await ProxyHost.query().insertAndFetch({ ...data, owner_user_id: owner.id });
    const row = await ProxyHost.query().findById(inserted.id).withGraphFetched('[certificate,owner,access_list.[clients,items]]');
    const result = await nginx.configure(ProxyHost, 'proxy_host', row);
    if (!result.nginx_online) throw new Error(result.nginx_err || 'Nginx rejected the new host');
    console.log(`Created proxy host ${row.id} for ${hostname}`);
  }
} catch (error) {
  if (inserted) {
    await nginx.deleteConfig('proxy_host', inserted, false, true);
    await ProxyHost.query().findById(inserted.id).patch({ is_deleted: true, enabled: false });
    await nginx.reload();
  }
  throw error;
} finally {
  await db().destroy();
}

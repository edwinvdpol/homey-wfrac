'use strict';

const originalFetch = require('node-fetch');
const { HttpAgent, HttpsAgent } = require('agentkeepalive');
const { Mutex, withTimeout } = require('async-mutex');
const Coder = require('./Coder');
const { blank, wait, filled } = require('./Utils');
const fetch = require('fetch-retry')(originalFetch, {
  retryDelay(attempt) {
    return (2 ** attempt) * 1000; // 1000, 2000
  },
  retryOn(attempt, error, response) {
    if (attempt > 1) {
      console.log(`Failed on attempt #${attempt}`);

      if (error) console.error('error', error);
      if (response) console.error('Response', response);

      return false;
    }

    if (response && response.ok) return false;

    // Drain the refused answer, so its connection is free for the retry
    if (response && response.body) response.body.resume();

    console.log(`Retry #${attempt + 1}`);

    return true;
  },
});

/*
 * Account management V2 (firmware from November 2026)
 * Commands and registration are made under the unit's MAC address with apiVer 2.0.
 * The official app decides per unit from its firmware.
 */
const COMMANDS_V2 = ['setAirconStat', 'updateAccountInfo', 'deleteAccountInfo'];
const ZT_MODEL_NR_RAW = 3;
const ZT_WIRELESS_V2_MIN = 40;
const MCU_V2_RANGES = [[140, 199], [220, 299]];

// An idle connection is kept for the next sync, and closed before the unit would close it.
// A connection the unit dropped meanwhile (e.g. at its hourly reset) fails fast and is retried on a new one.
const AGENT_FREE_SOCKET_TIMEOUT = 45000;
const AGENT_SOCKET_TIMEOUT = 15000;

// Registration results that can mean the request had the wrong format
const FORMAT_REFUSALS = [10, 20];

class Client {

  constructor(homey, settings, logId = null) {
    this.homey = homey;
    this.logId = logId;

    this.address = settings.ip_address || null;
    this.protocol = settings.protocol || null;
    this.operator_id = settings.operator_id || '';
    this.aircon_id = settings.aircon_id;

    this.ownLockExpires = 0;
    this.agents = {};

    // Account management, V1 until the firmware states otherwise
    this.accountVersion = 'V1';
    this.accountVersionSettled = false;
    this.mac = null;

    this.lock = withTimeout(new Mutex(), 7000, new Error('error.timeout'));
  }

  // Return the HTTP agent for the protocol, one per client so its connection is reused:
  // a new connection costs the unit a TLS handshake of about a second, during which it serves nobody else
  agent(protocol = this.protocol) {
    const key = protocol === 'https' ? 'https' : 'http';

    if (!this.agents[key]) {
      const options = {
        maxSockets: 1,
        maxFreeSockets: 1,
        freeSocketTimeout: AGENT_FREE_SOCKET_TIMEOUT,
        timeout: AGENT_SOCKET_TIMEOUT,
      };

      if (key === 'https') {
        options.rejectUnauthorized = false;
      }

      this.agents[key] = key === 'https' ? new HttpsAgent(options) : new HttpAgent(options);
    }

    return this.agents[key];
  }

  // Close the open connections
  close() {
    Object.values(this.agents).forEach((agent) => agent.destroy());
    this.agents = {};
  }

  // Make API call
  async call(command, contents = null, timestampOffset = 0, accountVersion = null) {
    if (blank(this.address)) return null;
    if (blank(this.operator_id)) throw new Error('error.operator_id');

    const release = await this.lock.acquire();

    let body;
    let json;
    let text;
    let response;

    try {
      if (this.protocol !== 'http' && this.protocol !== 'https') {
        await this.setProtocol();
      }

      body = this.getBody(command, timestampOffset, accountVersion);

      if (contents) {
        body.contents = contents;
      }

      this.log('[Call]', JSON.stringify(body));

      response = await fetch(`${this.protocol}://${this.address}:51443/beaver/command/${command}`, {
        method: 'POST',
        body: JSON.stringify(body),
        agent: this.agent(),
      });

      // Read the whole answer first, so the connection is free for the next call
      text = await response.text();

      // Check response
      await this.responseCheck(response);

      this.log('[Response]', text);
      json = JSON.parse(text);

      // Check JSON response
      if ('result' in json && json.result === 2) throw new Error('warning.unregistered');

      // Remember the end of the write lock this device holds, to tell
      // it apart from locks taken by other clients
      if (command === 'setAirconStat' && json.result === 0) {
        this.ownLockExpires = Math.max(this.ownLockExpires, body.timestamp + 60);
      }

      return json;
    } catch (err) {
      this.error('[Response]', err);

      if (err.message === 'warning.unregistered') throw err;
      if ('code' in err && err.code === 'EPROTO') throw new Error('error.protocol');

      // The unit answers on the network but its API port is closed, as happens after some firmware updates
      if ('code' in err && err.code === 'ECONNREFUSED') throw new Error('error.refused');

      throw new Error('error.connection');
    } finally {
      body = null;
      json = null;
      text = null;
      response = null;

      // Wait before process next call
      await wait();

      // Release lock
      release();
    }
  }

  // Get AirconStat, newer firmware refuses it without airconId
  async getAirconStat() {
    return this.call('getAirconStat', {
      airconId: this.aircon_id,
    });
  }

  // Delete AccountInfo
  async deleteAccountInfo() {
    // Every V2 client shares one account with the official app, deleting it would also lock out the app
    if (this.accountVersion === 'V2') {
      this.log('[Account] Not deleting the shared V2 account');

      return;
    }

    // Cancel lock
    this.lock.cancel();

    await this.call('deleteAccountInfo', {
      accountId: this.operator_id,
      airconId: this.aircon_id,
    });
  }

  // Set AirconStat
  async setAirconStat(airconStat) {
    let coder = new Coder();
    const nodes = ['compressorActive', 'electric', 'errorCode', 'indoorTemp', 'modelNoRaw', 'outdoorTemp', 'operatingCurrent'];

    // Delete nodes
    nodes.forEach((node) => delete airconStat[node]);

    this.log('[Set]', JSON.stringify(airconStat));

    const json = await this.call('setAirconStat', {
      airconId: this.aircon_id,
      airconStat: coder.toBase64(airconStat),
    });

    coder = null;
    airconStat = null;

    return json;
  }

  // Update AccountInfo
  // A refusal that may be about the format is tried once in the other format, which is kept when it works: the firmware does not always say
  async updateAccountInfo() {
    const first = this.accountVersion;
    const version = first === 'V2' ? 'V1' : 'V2';
    const result = await this.registerAs(first);

    if (result === 0) return;

    if (FORMAT_REFUSALS.includes(result) && await this.registerAs(version) === 0) {
      this.log(`[Account] Registration only worked as ${version}, staying on it`);
      this.accountVersion = version;
      this.accountVersionSettled = true;

      return;
    }

    throw new Error('warning.unregistered');
  }

  // Register in the given account format, returns the result code
  async registerAs(version) {
    if (version === 'V2' && blank(await this.getMac())) return null;

    const json = await this.call('updateAccountInfo', {
      accountId: version === 'V2' ? this.mac : this.operator_id,
      airconId: this.aircon_id,
      remote: 0,
      timezone: 'Europe/Amsterdam',
    }, 0, version);

    return json ? json.result : null;
  }

  // The unit's MAC address, which V2 uses as account
  async getMac() {
    if (blank(this.mac)) {
      const json = await this.call('getDeviceInfo');

      if (json && json.contents && filled(json.contents.macAddress)) {
        this.mac = String(json.contents.macAddress);
      }
    }

    return this.mac;
  }

  // Whether this is a ZT unit
  static isZT(modelNrRaw) {
    return modelNrRaw === ZT_MODEL_NR_RAW;
  }

  // Pick the account management from the firmware, as the official app does
  detectAccountVersion(modelNrRaw, wirelessFirmware, mcuFirmware) {
    if (this.accountVersionSettled) return;

    let version = 'V1';

    if (Client.isZT(modelNrRaw)) {
      const wireless = parseInt(wirelessFirmware, 10);
      if (wireless >= ZT_WIRELESS_V2_MIN) version = 'V2';
    } else {
      const mcu = parseInt(mcuFirmware, 10);
      if (MCU_V2_RANGES.some(([low, high]) => mcu >= low && mcu <= high)) version = 'V2';
    }

    if (version !== this.accountVersion) {
      this.log(`[Account] Firmware ${wirelessFirmware}/${mcuFirmware} uses account management ${version}`);
      this.accountVersion = version;
    }
  }

  // Request operation data, returns the decoded answer
  async requestOperationData(airconStat, codes, backdate = true) {
    let coder = new Coder();

    // Every setAirconStat gives this device a write lock of 60 seconds,
    // backdate the timestamp so other clients (e.g. Smart M-Air) are only
    // locked out for a few seconds by a request that changes nothing.
    // Under V2 the lock lasts one second, and since the unit takes its clock from the request,
    // a backdated request sees every write of the last minute as a running lock and is refused.
    const offset = backdate && this.accountVersion !== 'V2' ? -55 : 0;

    const json = await this.call('setAirconStat', {
      airconId: this.aircon_id,
      airconStat: coder.toStatusRequestBase64(airconStat, codes),
    }, offset);

    if (json.result !== 0 || !json.contents || !json.contents.airconStat) {
      coder = null;
      return null;
    }

    const stat = coder.fromBase64(json.contents.airconStat);
    coder = null;

    return stat;
  }

  getBody(command, timestampOffset = 0, accountVersion = null) {
    // Commands under V2 need the MAC, without it they go out as V1
    const v2 = COMMANDS_V2.includes(command) && (accountVersion || this.accountVersion) === 'V2' && filled(this.mac);

    const body = {
      apiVer: v2 ? '2.0' : '1.0',
      command,
      deviceId: this.aircon_id,
      operatorId: v2 ? this.mac : this.operator_id,
      timestamp: Math.floor(Date.now() / 1000) + timestampOffset,
    };

    if (v2 && command === 'setAirconStat') {
      body.opemode = 0;
    }

    return body;
  }

  // Check response status
  responseCheck = (res) => {
    if (res.ok) return res;

    this.error('[responseCheck]', res);

    if (res.status === 501) {
      throw new Error('error.not_supported');
    }

    throw new Error('error.connection');
  };

  async setProtocol() {
    this.log('Setting protocol');
    this.protocol = null;

    try {
      this.log('Trying HTTP protocol...');

      const response = await originalFetch(`http://${this.address}:51443/beaver/command/getDeviceInfo`, {
        method: 'POST',
        body: JSON.stringify(this.getBody('getDeviceInfo')),
        agent: this.agent('http'),
      });

      await response.text();

      this.protocol = 'http';
      this.log('HTTP protocol success!');
    } catch (err) {
      this.error('HTTP protocol failed', err);
    }

    if (this.protocol === 'http') return;

    // Wait before trying HTTPS protocol
    await wait();

    try {
      this.log('Trying HTTPS protocol...');

      this.protocol = 'https';

      const response = await originalFetch(`https://${this.address}:51443/beaver/command/getDeviceInfo`, {
        method: 'POST',
        body: JSON.stringify(this.getBody('getDeviceInfo')),
        agent: this.agent('https'),
      });

      await response.text();

      this.log('HTTPS protocol success!');
    } catch (err) {
      this.error('HTTPS protocol failed', err);
      this.protocol = null;
    }
  }

  /*
  | Log functions
  */

  error(...args) {
    if (!this.homey) return;
    if (filled(this.logId) && this.aircon_id !== this.logId) return;

    this.homey.error(`[Client] [${this.address}] [${this.aircon_id}] [${this.protocol}]`, ...args);
  }

  log(...args) {
    if (!this.homey) return;
    if (filled(this.logId) && this.aircon_id !== this.logId) return;

    this.homey.log(`[Client] [${this.address}] [${this.aircon_id}] [${this.protocol}]`, ...args);
  }

}

module.exports = Client;

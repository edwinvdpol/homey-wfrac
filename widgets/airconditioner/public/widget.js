'use strict';

/* eslint-env browser */
/* global Air */

const WIDTH = 400;
const POLL_INTERVAL = 5000; // Miliseconds
const SEND_DELAY = 500; // Miliseconds, combines taps on the temperature
const ERROR_DURATION = 6000; // Miliseconds
const MIN_TEMPERATURE = 18; // Outside this range the app turns on vacant property mode
const MAX_TEMPERATURE = 30;

const MODES = {
  auto: { tint: [222, 255, 200], icon: 'M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5' },
  cool: { tint: [190, 228, 255], icon: 'M12 2v20M3.3 7l17.4 10M20.7 7L3.3 17M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5' },
  heat: { tint: [255, 176, 104], icon: 'M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' },
  dry: { tint: [255, 234, 150], icon: 'M12 3c4 4.6 6 7.6 6 10.6a6 6 0 0 1-12 0C6 10.6 8 7.6 12 3M9.5 14a2.6 2.6 0 0 0 2.5 2.6' },
  fan: { tint: [190, 245, 238], icon: 'M3 9h11a3 3 0 1 0-3-3M3 13h16a3 3 0 1 1-3 3M3 17h7a2.5 2.5 0 1 1-2.5 2.5' },
};

// Speed of the drawn air in pixels per second
const FAN_SPEEDS = {
  auto: 110, lowest: 45, low: 80, high: 150, highest: 250,
};

// Angle of the drawn flap in degrees below horizontal
const VERTICAL = {
  auto: 33, highest: 8, middle: 25, normal: 42, lowest: 60,
};

const HORIZONTAL = ['auto', 'left-left', 'left-center', 'center-center', 'center-right', 'right-right', 'left-right', 'right-left'];
const SIDES = { left: -0.7, center: 0, right: 0.7 };
const SIDE_ANGLES = { left: 125, center: 90, right: 55 };

const $ = (id) => document.getElementById(id);

/*
| Icons
*/

function svg(path, size) {
  return `<svg viewBox="0 0 ${size} ${size}" aria-hidden="true"><path d="${path}"></path></svg>`;
}

function arrow(x, y, angle, length) {
  const point = (degrees, distance, fromX, fromY) => {
    const radians = degrees * Math.PI / 180;

    return [fromX + distance * Math.cos(radians), fromY + distance * Math.sin(radians)].map((value) => Number(value.toFixed(1)));
  };

  const [tipX, tipY] = point(angle, length, x, y);

  return `M${x} ${y}L${tipX} ${tipY}M${point(angle + 145, 7, tipX, tipY).join(' ')}L${tipX} ${tipY}L${point(angle - 145, 7, tipX, tipY).join(' ')}`;
}

function fanIcon(bars) {
  let path = '';

  for (let bar = 1; bar <= bars; bar++) {
    path += `M${15 + (bar - (bars + 1) / 2) * 7} 25V${25 - bar * 5}`;
  }

  return svg(path, 30);
}

function horizontalIcon(position) {
  if (position === 'right-left') return svg(arrow(3, 9, 55, 15) + arrow(31, 9, 125, 15), 34);

  const [left, right] = position.split('-');
  const start = (side, x) => x + { left: 4, center: 0, right: -4 }[side];

  return svg(arrow(start(left, 9), 8, SIDE_ANGLES[left], 18) + arrow(start(right, 25), 8, SIDE_ANGLES[right], 18), 34);
}

/*
| Widget
*/

class Widget {

  constructor(homey) {
    this.homey = homey;
    this.deviceId = homey.getDeviceIds()[0];
    this.state = null; // Last state received from the app
    this.changes = {}; // Changed by the user, not confirmed yet
    this.air = new Air($('air'), $('flap'));

    this.build();
    this.scale();
    window.addEventListener('resize', () => this.scale());
  }

  t(key) {
    return this.homey.__(`widget.${key}`);
  }

  start() {
    if (!this.deviceId) {
      this.block(this.t('select_device'));

      return;
    }

    this.refresh();
    setInterval(() => this.refresh(), POLL_INTERVAL);
    document.addEventListener('visibilitychange', () => this.refresh());
  }

  scale() {
    $('widget').style.transform = `scale(${document.documentElement.clientWidth / WIDTH})`;
  }

  /*
  | Communication with the app
  */

  async refresh() {
    if (document.hidden || this.sending) return;

    try {
      const state = await this.homey.api('GET', `/devices/${this.deviceId}`);

      // Sent meanwhile, this state may be from before
      if (this.sending) return;

      this.state = state;
      this.render();
    } catch (err) {
      if (this.state) this.showError(err);
      else this.block(err.message);
    }
  }

  change(values) {
    Object.assign(this.changes, values);
    this.error = null;
    this.homey.hapticFeedback();
    this.render();

    clearTimeout(this.sendTimeout);
    this.sendTimeout = setTimeout(() => this.send(), SEND_DELAY);
  }

  async send() {
    // One at a time, what changed meanwhile is sent afterwards
    if (this.sending || !Object.keys(this.changes).length) return;

    const values = { ...this.changes };
    this.sending = true;

    try {
      this.state = await this.homey.api('PUT', `/devices/${this.deviceId}`, values);
    } catch (err) {
      this.showError(err);
    }

    this.sending = false;

    // Keep what the user changed while sending
    for (const [name, value] of Object.entries(values)) {
      if (this.changes[name] === value) delete this.changes[name];
    }

    this.render();
    this.send();
  }

  showError(err) {
    this.error = err.message;
    clearTimeout(this.errorTimeout);
    this.errorTimeout = setTimeout(() => {
      this.error = null;
      this.render();
    }, ERROR_DURATION);
    this.render();
  }

  /*
  | Controls
  */

  build() {
    for (const element of document.querySelectorAll('[data-text]')) element.textContent = this.t(element.dataset.text);

    for (const [id, name] of Object.entries({ down: 'colder', up: 'warmer', close: 'close' })) {
      $(id).setAttribute('aria-label', this.t(name));
    }

    this.options('operating_mode', Object.keys(MODES), (mode) => {
      return `${svg(MODES[mode].icon, 24)}<span>${this.t(`mode.${mode}`)}</span>`;
    }, 'mode', (mode) => this.change({ operating_mode: mode, onoff: true }));

    this.options('fan_speed', Object.keys(FAN_SPEEDS), (speed, index) => fanIcon(index), 'position', (speed) => this.change({ fan_speed: speed }));

    this.options('vertical_position', Object.keys(VERTICAL), (position) => {
      return svg(arrow(5, position === 'highest' ? 14 : 6, VERTICAL[position], 25), 34);
    }, 'position', (position) => this.changeDirection({ vertical_position: position }));

    this.options('horizontal_position', HORIZONTAL, horizontalIcon, 'position', (position) => this.changeDirection({ horizontal_position: position }));

    $('power').onclick = () => this.change({ onoff: !this.values().onoff });
    $('down').onclick = () => this.changeTemperature(-0.5);
    $('up').onclick = () => this.changeTemperature(0.5);
    $('auto3d').onclick = () => this.change({ '3d_auto': !this.values()['3d_auto'] });
    $('open').onclick = () => this.toggleAirflow(true);
    $('close').onclick = () => this.toggleAirflow(false);
  }

  options(id, values, content, names, pick) {
    values.forEach((value, index) => {
      const button = document.createElement('button');

      button.type = 'button';
      button.dataset.value = value;
      button.innerHTML = value === 'auto' && names === 'position' ? this.t('position.auto') : content(value, index);
      button.setAttribute('aria-label', this.name(names, value));
      button.onclick = () => pick(value);
      $(id).append(button);
    });
  }

  // Name of a mode or position, a horizontal position has one for each side
  name(names, value) {
    if (!value) return '';

    return value.split('-').map((part) => this.t(`${names}.${part}`)).join(' - ');
  }

  toggleAirflow(open) {
    $('airflow').hidden = !open;
    $('controls').hidden = open;
  }

  // Choosing a direction turns off 3D AUTO, as the unit does
  changeDirection(values) {
    this.change(this.values()['3d_auto'] ? { ...values, '3d_auto': false } : values);
  }

  changeTemperature(step) {
    const target = this.values().target_temperature;

    this.change({ target_temperature: Math.min(MAX_TEMPERATURE, Math.max(MIN_TEMPERATURE, target + step)) });
  }

  /*
  | Rendering
  */

  values() {
    return { ...this.state.values, ...this.changes };
  }

  temperature(value) {
    if (typeof value !== 'number') return '-';

    return `${value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}°`;
  }

  // Compressor status of the unit, with the power it uses
  status(values) {
    if (this.error) return this.error;
    if (!values.onoff) return this.t('status.off');
    if (values.vacant_property_mode) return this.t('status.vacant');

    const { operating_mode: mode, compressor_active: active, measure_power: power } = values;
    let status = this.t(`status.${mode}`);

    // Not while changes are pending, the reported status is from before
    if (active === false && ['auto', 'cool', 'heat'].includes(mode) && !Object.keys(this.changes).length) {
      status = this.t('status.idle');
    }

    return typeof power === 'number' && power > 0 ? `${status}, ${Math.round(power)} W` : status;
  }

  block(message) {
    $('widget').className = 'off blocked';
    $('message').textContent = message;
    $('message').hidden = false;

    for (const id of ['controls', 'airflow', 'up', 'down', 'power']) $(id).hidden = true;
  }

  render() {
    if (!this.state) return;

    const values = this.values();
    const { available } = this.state;
    const on = available && values.onoff === true;
    const mode = values.operating_mode;
    const auto3d = values['3d_auto'] === true;
    const showTarget = on && mode !== 'fan' && typeof values.target_temperature === 'number';

    $('widget').className = `${on ? mode : 'off'}${available ? '' : ' blocked'}`;
    $('message').hidden = true;
    $('controls').hidden = !$('airflow').hidden;
    $('power').hidden = false;

    $('name').textContent = this.state.name;
    $('status').textContent = available ? this.status(values) : this.t('status.unavailable');
    $('power').setAttribute('aria-label', this.t(on ? 'turn_off' : 'turn_on'));
    $('power').setAttribute('aria-pressed', String(on));

    $('label').textContent = this.t(showTarget ? 'target' : 'indoor');
    $('value').textContent = this.temperature(showTarget ? values.target_temperature : values.measure_temperature);
    $('down').hidden = !showTarget || values.vacant_property_mode === true;
    $('up').hidden = $('down').hidden;
    this.measured('indoor', showTarget ? values.measure_temperature : null);
    this.measured('outdoor', values['measure_temperature.outdoor']);

    this.select('operating_mode', on ? mode : null);
    this.select('fan_speed', values.fan_speed);
    this.select('vertical_position', auto3d ? null : values.vertical_position);
    this.select('horizontal_position', auto3d ? null : values.horizontal_position);
    $('auto3d').setAttribute('aria-checked', String(auto3d));

    const vertical = auto3d ? '3D AUTO' : this.name('position', values.vertical_position);
    const horizontal = auto3d ? '3D AUTO' : this.name('position', values.horizontal_position);

    $('fan_name').textContent = this.name('position', values.fan_speed);
    $('vertical_name').textContent = vertical;
    $('horizontal_name').textContent = horizontal;
    $('airflow_name').textContent = auto3d ? '3D AUTO' : `${vertical}, ${horizontal}`;

    this.renderAir(values, on, auto3d);
  }

  renderAir(values, on, auto3d) {
    const { vertical_position: vertical, horizontal_position: horizontal } = values;
    const [left, right] = (horizontal || 'auto').split('-');
    const idle = values.compressor_active === false && !Object.keys(this.changes).length;

    let level = 0;
    if (on) level = idle ? 0.6 : 1;

    this.air.set({
      angle: VERTICAL[vertical] || VERTICAL.auto,
      left: SIDES[left] || 0,
      right: SIDES[right] || 0,
      speed: FAN_SPEEDS[values.fan_speed] || FAN_SPEEDS.auto,
      tint: (MODES[values.operating_mode] || MODES.auto).tint,
      swingVertical: vertical === 'auto',
      swingHorizontal: horizontal === 'auto',
      auto3d,
      level,
    });
  }

  measured(id, value) {
    const known = typeof value === 'number';

    $(id).hidden = !known;

    if (!known) return;

    const temperature = document.createElement('b');
    temperature.textContent = this.temperature(value);
    $(id).replaceChildren(`${this.t(id)} `, temperature);
  }

  select(id, value) {
    for (const button of $(id).children) button.setAttribute('aria-pressed', String(button.dataset.value === value));
  }

}

// Called by Homey
// eslint-disable-next-line no-unused-vars
function onHomeyReady(homey) {
  new Widget(homey).start();
  homey.ready();
}

'use strict';

// Find the device selected in the widget settings
function getDevice(homey, id) {
  const device = homey.drivers.getDriver('wfrac').getDevices().find((item) => item.__id === id);

  if (!device) throw new Error(homey.__('widget.no_device'));

  return device;
}

module.exports = {

  async getState({ homey, params }) {
    return getDevice(homey, params.id).getWidgetState();
  },

  async setState({ homey, params, body }) {
    return getDevice(homey, params.id).setWidgetValues(body);
  },

};

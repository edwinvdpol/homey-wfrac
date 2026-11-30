# Mitsubishi (WF-RAC) for Homey

![Homey App Validation](https://github.com/edwinvdpol/homey-wfrac/actions/workflows/validate.yml/badge.svg)

The Mitsubishi WF-RAC Homey App enables effortless integration between your Mitsubishi Electric air conditioners equipped with Wi-Fi adaptors and your Homey smart home system. With this app, you can take control of your indoor climate while enhancing comfort and energy efficiency.

The app allows you to monitor and adjust the settings of your Mitsubishi Electric air conditioners directly from the Homey interface. You can easily control temperature, fan speed, and operation modes, ensuring the perfect indoor environment at any time. By using Homey’s powerful automation capabilities, you can create flows to synchronize your air conditioning with other smart devices, optimize energy usage, or adapt to your daily routines automatically.

Ensure that your air conditioners have static IP addresses on your local network and that they have a strong and stable WiFi signal.

This app is **not compatible** with models that use the newer INWFIMHI001I000 WiFi adapter configured via the AC-Cloud app.

## Energy on multi-split systems

On a multi-split system, several indoor units share one outdoor unit. The outdoor unit does almost all of the work, and the WiFi module of each indoor unit reports the outdoor unit's values, not the indoor unit's own share:

- **Power:** every indoor unit shows the same value, the power of the whole outdoor unit.
- **Energy (kWh):** while an indoor unit is running, its counter counts the consumption of the whole outdoor unit. While it's off, its counter stops.

So if you add up the indoor units, for example in Homey Energy, the consumption is counted two or more times. The air conditioner doesn't report which indoor units belong to which outdoor unit, so the app can't correct this itself.

**What to do**

1. Choose one indoor unit per outdoor unit to count, preferably the one that runs most.
2. Turn on **Exclude from Energy** (at the bottom of the device settings) for all other indoor units on that outdoor unit.

Don't turn off **Measure live power** for this: it only stops the live power reading, not the energy (kWh) count.

**Limitations**

- While only excluded indoor units are running, their consumption isn't counted, so the total comes out low.
- The values are estimates: power in steps of about 60 W, energy in steps of 0.25 kWh.
- For exact figures, use a separate energy meter on the outdoor unit's power supply.

The [Home Assistant integration](https://github.com/blues-sechseck/Mitsubishi-WF-RAC-Integration) for these air conditioners describes the same behaviour, measured on a real multi-split system, and handles it the same way.

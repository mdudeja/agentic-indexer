const fs = require('node:fs')
const { join, resolve: resolvePath } = require('path')
import Default, * as utils from './utils.js'
import './polyfill.js'

/** Base URL for the API. */
const API_URL = process.env.API_URL
let counter = 0

/**
 * Loads a config file.
 * @param {string} path
 */
export async function loadConfig(path) {
  const raw = fs.readFileSync(join(path, 'config.json'))
  const parsed = utils.parse(raw)
  return new Config(parsed, API_URL)
}

export class Service extends Base {
  #secret = 1
  static instances = 0

  start() {
    counter++
    return this.run(loadConfig)
  }
}

export const handler = async (event) => {
  if (!event) throw new MissingEvent()
  return Default(event)
}

function render() {
  return <Panel.Header title={API_URL}><Item /></Panel.Header>
}

exports.legacy = function () {
  return render()
}

export { render, counter as count }
export * from './shared.js'
export { helper as aid } from './helpers.js'

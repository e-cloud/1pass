/* eslint-disable radix, no-plusplus */
const $ = (selector, context = document) => context.querySelector(selector)

function getScript(url) {
  return new Promise(function (resolve, reject) {
    const xhr = new XMLHttpRequest()

    xhr.addEventListener('load', function () {
      if (xhr.status === 200 || xhr.status === 304) {
        resolve(xhr.responseText)
      } else {
        reject(new Error('Script load failed'), xhr.responseText)
      }
    })

    xhr.open('GET', url)
    xhr.send()
  })
}

function objectToQuerystring(obj) {
  return Object.keys(obj).reduce(function (queries, key) {
    const encodedKey = encodeURIComponent(key)
    const val = encodeURIComponent(obj[encodedKey])
    queries.push(encodedKey + '=' + val)
    return queries
  }, []).join('&')
}

function utf8ToBase64(str) {
  return window.btoa(unescape(encodeURIComponent(str)))
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function passLenOptions(selected) {
  let options = ''
  for (let len = 6; len <= 128; len++) {
    options += `<option value="${len}"${len === selected ? ' selected="true"' : ''}>${len}</option>`
  }
  return options
}

const state = {
  bookmarkletSrc: ''
}

const octopus = {
  init() {
    getScript('./bundle.js')
      // .then(function (source) {
      //   return getScript('./mobile-offline.html')
      //     .then(function (offlineSrc) {
      //       return [source, offlineSrc]
      //     })
      // })
      // .catch(function () {
      //   alert('小书签脚本加载出错，请刷新重试')
      // })
      .then(function (source) {
        state.bookmarkletSrc = source
        //state.offlineSrc = offlineSrc
        view.init()
      })
  },
  genNewSalt(size = 32) {
    // base64 characters
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('')
    const maxCharIndex = chars.length - 1
    const salts = []
    for (let i = size; i > 0; --i) {
      salts.push(chars[Math.floor(Math.random() * maxCharIndex)])
    }
    return salts.join('')
  },
  generate(source, formData) {
    const versionMatch = source.match(/version:['"]([^'"]+)['"]/)
    const version = versionMatch ? versionMatch[1] : '0.0.0'
    // 内联面板模板里的占位符也必须替换，否则书签面板会显示 $VERSION$ 等字面量
    const withTemplate = source
      .split('$PASS_OUT_RANGE$').join(passLenOptions(formData.passOutLen))
      .split('$IT_COUNT$').join(String(formData.itCount))
      .split('$SALT$').join(escapeHtml(formData.salt))
      .split('$VERSION$').join(version)
      .split('$DOMAIN$').join('')
    return withTemplate
      .replace(/passOutLen:.+?,/, `passOutLen:${formData.passOutLen},`)
      .replace(/charset:.+?,/, `charset:${formData.charset},`)
      .replace(/itCount:.+?,/, `itCount:${formData.itCount},`)
      .replace(/salt:\s*?['"][^'"]+['"]/, `salt:${JSON.stringify(formData.salt)}`)
  }
}

const view = {
  init() {
    view.bindEventHandlers()
    view.updateLinks($('#install-form'))
  },
  bindEventHandlers() {
    $('#change-salt').addEventListener('click', function () {
      $('#salt').value = octopus.genNewSalt()
    })

    $('#install-form').addEventListener('submit', function (event) {
      event.preventDefault()
      const formElements = event.target.elements
      view.updateLinks(formElements)
    })
  },
  updateLinks(formElements) {
    const data = {
      charset: parseInt(formElements.charset.value),
      passOutLen: parseInt(formElements.passLen.value),
      itCount: parseInt(formElements.iteration.value),
      salt: formElements.salt.value || ''
    }
    const bookmarkletSrc = octopus.generate(state.bookmarkletSrc, data)

    $('#bookmarklet').setAttribute('href', `javascript:${bookmarkletSrc}`)

    // const offlineSrc = octopus.generate(state.offlineSrc, data)

    // $('#mobile_offline').setAttribute('href', `data:text/html;charset=utf-8;base64,${utf8ToBase64(offlineSrc)}`)

    $('#mobile').setAttribute('href', `mobile.html?${objectToQuerystring(data)}`)

    $('#mobile_offline').setAttribute('href', './pwa.html?' + objectToQuerystring(data))
  }
}

octopus.init()

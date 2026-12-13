const saltId = 'onepass.salt'
const itCountId = 'onepass.itCount'
const passOutLenId = 'onepass.passOutLen'
const charsetId = 'onepass.charset'
const confirmId = 'onepass.user-confirm'

// V0 自己的 localStorage 键白名单，清缓存只允许删除这些键
const ownStorageIds = [saltId, itCountId, passOutLenId, charsetId, confirmId]

export function saveSalt(salt) {
  localStorage.setItem(saltId, salt)
}

export function checkIfPermissionAsked() {
  return !!JSON.parse(localStorage.getItem(confirmId))
}

export function confirmPermission() {
  localStorage.setItem(confirmId, true)
}

export function clearCache() {
  // 仅删除 OnePass V0 自己的键，不能清空整个同源 localStorage
  // （同源的其他应用/V1 数据必须保留）
  ownStorageIds.forEach((id) => localStorage.removeItem(id))
}

export function recoverFromStorage(state) {
  const salt = localStorage.getItem(saltId)
  const itCount = localStorage.getItem(itCountId)
  const charset = localStorage.getItem(charsetId)
  const passOutLen = localStorage.getItem(passOutLenId)
  const hasConfirm = checkIfPermissionAsked()
  state.salt = salt || state.salt
  state.itCount = itCount || state.itCount
  state.charset = charset || state.charset
  state.passOutLen = passOutLen || state.passOutLen
  state.confirmStorage = hasConfirm
}

export function saveAllToStorage(state) {
  localStorage.setItem(saltId, state.salt)
  localStorage.setItem(itCountId, state.itCount)
  localStorage.setItem(charsetId, state.charset)
  localStorage.setItem(passOutLenId, state.passOutLen)
}

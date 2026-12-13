'use strict';

var commonjsGlobal = typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : typeof global !== 'undefined' ? global : typeof self !== 'undefined' ? self : {};

function createCommonjsModule(fn, module) {
	return module = { exports: {} }, fn(module, module.exports), module.exports;
}

var sha3 = createCommonjsModule(function (module, exports) {
(function(N){function w(d,b,h){var a=[],c=0,l,k,f,g,m,e,n,p,q=!1,r=[],v=[],x,w=!1,y=!1,u=-1;h=h||{};l=h.encoding||"UTF8";x=h.numRounds||1;if(x!==parseInt(x,10)||1>x)throw Error("numRounds must a integer >= 1");if(0===d.lastIndexOf("SHA3-",0)||0===d.lastIndexOf("SHAKE",0)){var B=6;e=A;p=function(a){var c=[],b;for(b=0;5>b;b+=1)c[b]=a[b].slice();return c};u=1;if("SHA3-224"===d)m=1152,g=224;else if("SHA3-256"===d)m=1088,g=256;else if("SHA3-384"===d)m=832,g=384;else if("SHA3-512"===d)m=576,
g=512;else if("SHAKE128"===d)m=1344,g=-1,B=31,y=!0;else if("SHAKE256"===d)m=1088,g=-1,B=31,y=!0;else throw Error("Chosen SHA variant is not supported");n=function(a,c,b,d,k){b=m;var g=B,l,f=[],h=b>>>5,e=0,n=c>>>5;for(l=0;l<n&&c>=b;l+=h)d=A(a.slice(l,l+h),d),c-=b;a=a.slice(l);for(c%=b;a.length<h;)a.push(0);l=c>>>3;a[l>>2]^=g<<l%4*8;a[h-1]^=2147483648;for(d=A(a,d);32*f.length<k;){a=d[e%5][e/5|0];f.push(a.b);if(32*f.length>=k)break;f.push(a.a);e+=1;0===64*e%b&&(A(null,d),e=0);}return f};}else throw Error("Chosen SHA variant is not supported");
f=C(b,l,u);k=z(d);this.setHMACKey=function(a,c,b){var f;if(!0===q)throw Error("HMAC key already set");if(!0===w)throw Error("Cannot set HMAC key after calling update");if(!0===y)throw Error("SHAKE is not supported for HMAC");l=(b||{}).encoding||"UTF8";c=C(c,l,u)(a);a=c.binLen;c=c.value;f=m>>>3;b=f/4-1;for(f<a/8&&(c=n(c,a,0,z(d),g));c.length<=b;)c.push(0);for(a=0;a<=b;a+=1)r[a]=c[a]^909522486,v[a]=c[a]^1549556828;k=e(r,k);q=!0;};this.update=function(b){var d,l,g,h=0,n=m>>>5;d=f(b,a,c);b=d.binLen;l=
d.value;d=b>>>5;for(g=0;g<d;g+=n)h+m<=b&&(k=e(l.slice(g,g+n),k),h+=m);a=l.slice(h>>>5);c=b%m;w=!0;};this.getHash=function(b,l){var f,h,m,e;if(!0===q)throw Error("Cannot call getHash after setting HMAC key");m=D(l);if(!0===y){if(-1===m.shakeLen)throw Error("shakeLen must be specified in options");g=m.shakeLen;}switch(b){case "HEX":f=function(a){return E(a,g,u,m)};break;case "B64":f=function(a){return F(a,g,u,m)};break;case "BYTES":f=function(a){return G(a,g,u)};break;case "ARRAYBUFFER":try{h=new ArrayBuffer(0);}catch(t){throw Error("ARRAYBUFFER not supported by this environment");
}f=function(a){return H(a,g,u)};break;case "UINT8ARRAY":try{h=new Uint8Array(0);}catch(t){throw Error("UINT8ARRAY not supported by this environment");}f=function(a){return I(a,g,u)};break;default:throw Error("format must be HEX, B64, BYTES, ARRAYBUFFER, or UINT8ARRAY");}e=n(a.slice(),c,0,p(k),g);for(h=1;h<x;h+=1)!0===y&&0!==g%32&&(e[e.length-1]&=16777215>>>24-g%32),e=n(e,g,0,z(d),g);return f(e)};this.getHMAC=function(b,l){var f,h,m,r;if(!1===q)throw Error("Cannot call getHMAC without first setting HMAC key");
m=D(l);switch(b){case "HEX":f=function(a){return E(a,g,u,m)};break;case "B64":f=function(a){return F(a,g,u,m)};break;case "BYTES":f=function(a){return G(a,g,u)};break;case "ARRAYBUFFER":try{f=new ArrayBuffer(0);}catch(O){throw Error("ARRAYBUFFER not supported by this environment");}f=function(a){return H(a,g,u)};break;case "UINT8ARRAY":try{f=new Uint8Array(0);}catch(O){throw Error("UINT8ARRAY not supported by this environment");}f=function(a){return I(a,g,u)};break;default:throw Error("outputFormat must be HEX, B64, BYTES, ARRAYBUFFER, or UINT8ARRAY");
}h=n(a.slice(),c,0,p(k),g);r=e(v,z(d));r=n(h,g,0,r,g);return f(r)};}function e(d,b){this.a=d;this.b=b;}function J(d,b,h,a){var c,l,k,f,g;b=b||[0];h=h||0;l=h>>>3;g=-1===a?3:0;for(c=0;c<d.length;c+=1)f=c+l,k=f>>>2,b.length<=k&&b.push(0),b[k]|=d[c]<<8*(g+f%4*a);return {value:b,binLen:8*d.length+h}}function E(d,b,h,a){var c="";b/=8;var l,k,f;f=-1===h?3:0;for(l=0;l<b;l+=1)k=d[l>>>2]>>>8*(f+l%4*h),c+="0123456789abcdef".charAt(k>>>4&15)+"0123456789abcdef".charAt(k&15);return a.outputUpper?c.toUpperCase():c}
function F(d,b,h,a){var c="",l=b/8,k,f,g,m;m=-1===h?3:0;for(k=0;k<l;k+=3)for(f=k+1<l?d[k+1>>>2]:0,g=k+2<l?d[k+2>>>2]:0,g=(d[k>>>2]>>>8*(m+k%4*h)&255)<<16|(f>>>8*(m+(k+1)%4*h)&255)<<8|g>>>8*(m+(k+2)%4*h)&255,f=0;4>f;f+=1)8*k+6*f<=b?c+="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charAt(g>>>6*(3-f)&63):c+=a.b64Pad;return c}function G(d,b,h){var a="";b/=8;var c,l,k;k=-1===h?3:0;for(c=0;c<b;c+=1)l=d[c>>>2]>>>8*(k+c%4*h)&255,a+=String.fromCharCode(l);return a}function H(d,b,h){b/=
8;var a,c=new ArrayBuffer(b),l,k;k=new Uint8Array(c);l=-1===h?3:0;for(a=0;a<b;a+=1)k[a]=d[a>>>2]>>>8*(l+a%4*h)&255;return c}function I(d,b,h){b/=8;var a,c=new Uint8Array(b),l;l=-1===h?3:0;for(a=0;a<b;a+=1)c[a]=d[a>>>2]>>>8*(l+a%4*h)&255;return c}function D(d){var b={outputUpper:!1,b64Pad:"=",shakeLen:-1};d=d||{};b.outputUpper=d.outputUpper||!1;!0===d.hasOwnProperty("b64Pad")&&(b.b64Pad=d.b64Pad);if(!0===d.hasOwnProperty("shakeLen")){if(0!==d.shakeLen%8)throw Error("shakeLen must be a multiple of 8");
b.shakeLen=d.shakeLen;}if("boolean"!==typeof b.outputUpper)throw Error("Invalid outputUpper formatting option");if("string"!==typeof b.b64Pad)throw Error("Invalid b64Pad formatting option");return b}function C(d,b,h){switch(b){case "UTF8":case "UTF16BE":case "UTF16LE":break;default:throw Error("encoding must be UTF8, UTF16BE, or UTF16LE");}switch(d){case "HEX":d=function(a,c,b){var d=a.length,f,g,m,e,n,p;if(0!==d%2)throw Error("String of HEX type must be in byte increments");c=c||[0];b=b||0;n=b>>>
3;p=-1===h?3:0;for(f=0;f<d;f+=2){g=parseInt(a.substr(f,2),16);if(isNaN(g))throw Error("String of HEX type contains invalid characters");e=(f>>>1)+n;for(m=e>>>2;c.length<=m;)c.push(0);c[m]|=g<<8*(p+e%4*h);}return {value:c,binLen:4*d+b}};break;case "TEXT":d=function(a,c,d){var k,f,g=0,m,e,n,p,q,r;c=c||[0];d=d||0;n=d>>>3;if("UTF8"===b)for(r=-1===h?3:0,m=0;m<a.length;m+=1)for(k=a.charCodeAt(m),f=[],128>k?f.push(k):2048>k?(f.push(192|k>>>6),f.push(128|k&63)):55296>k||57344<=k?f.push(224|k>>>12,128|k>>>6&
63,128|k&63):(m+=1,k=65536+((k&1023)<<10|a.charCodeAt(m)&1023),f.push(240|k>>>18,128|k>>>12&63,128|k>>>6&63,128|k&63)),e=0;e<f.length;e+=1){q=g+n;for(p=q>>>2;c.length<=p;)c.push(0);c[p]|=f[e]<<8*(r+q%4*h);g+=1;}else if("UTF16BE"===b||"UTF16LE"===b)for(r=-1===h?2:0,f="UTF16LE"===b&&1!==h||"UTF16LE"!==b&&1===h,m=0;m<a.length;m+=1){k=a.charCodeAt(m);!0===f&&(e=k&255,k=e<<8|k>>>8);q=g+n;for(p=q>>>2;c.length<=p;)c.push(0);c[p]|=k<<8*(r+q%4*h);g+=2;}return {value:c,binLen:8*g+d}};break;case "B64":d=function(a,
c,b){var d=0,f,g,e,t,n,p,q,r;if(-1===a.search(/^[a-zA-Z0-9=+\/]+$/))throw Error("Invalid character in base-64 string");g=a.indexOf("=");a=a.replace(/\=/g,"");if(-1!==g&&g<a.length)throw Error("Invalid '=' found in base-64 string");c=c||[0];b=b||0;p=b>>>3;r=-1===h?3:0;for(g=0;g<a.length;g+=4){n=a.substr(g,4);for(e=t=0;e<n.length;e+=1)f="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(n.charAt(e)),t|=f<<18-6*e;for(e=0;e<n.length-1;e+=1){q=d+p;for(f=q>>>2;c.length<=f;)c.push(0);
c[f]|=(t>>>16-8*e&255)<<8*(r+q%4*h);d+=1;}}return {value:c,binLen:8*d+b}};break;case "BYTES":d=function(a,c,b){var d,e,g,m,t,n;c=c||[0];b=b||0;g=b>>>3;n=-1===h?3:0;for(e=0;e<a.length;e+=1)d=a.charCodeAt(e),t=e+g,m=t>>>2,c.length<=m&&c.push(0),c[m]|=d<<8*(n+t%4*h);return {value:c,binLen:8*a.length+b}};break;case "ARRAYBUFFER":try{d=new ArrayBuffer(0);}catch(a){throw Error("ARRAYBUFFER not supported by this environment");}d=function(a,c,b){return J(new Uint8Array(a),c,b,h)};break;case "UINT8ARRAY":try{d=
new Uint8Array(0);}catch(a){throw Error("UINT8ARRAY not supported by this environment");}d=function(a,b,d){return J(a,b,d,h)};break;default:throw Error("format must be HEX, TEXT, B64, BYTES, ARRAYBUFFER, or UINT8ARRAY");}return d}function K(d,b){return 32<b?(b-=32,new e(d.b<<b|d.a>>>32-b,d.a<<b|d.b>>>32-b)):0!==b?new e(d.a<<b|d.b>>>32-b,d.b<<b|d.a>>>32-b):d}function v(d,b){return new e(d.a^b.a,d.b^b.b)}function z(d){var b=[];if(0===d.lastIndexOf("SHA3-",0)||0===d.lastIndexOf("SHAKE",0))for(d=0;5>d;d+=
1)b[d]=[new e(0,0),new e(0,0),new e(0,0),new e(0,0),new e(0,0)];else throw Error("No SHA variants supported");return b}function A(d,b){var h,a,c,l,k=[],f=[];if(null!==d)for(a=0;a<d.length;a+=2)b[(a>>>1)%5][(a>>>1)/5|0]=v(b[(a>>>1)%5][(a>>>1)/5|0],new e(d[a+1],d[a]));for(h=0;24>h;h+=1){l=z("SHA3-");for(a=0;5>a;a+=1){c=b[a][0];var g=b[a][1],m=b[a][2],t=b[a][3],n=b[a][4];k[a]=new e(c.a^g.a^m.a^t.a^n.a,c.b^g.b^m.b^t.b^n.b);}for(a=0;5>a;a+=1)f[a]=v(k[(a+4)%5],K(k[(a+1)%5],1));for(a=0;5>a;a+=1)for(c=0;5>
c;c+=1)b[a][c]=v(b[a][c],f[a]);for(a=0;5>a;a+=1)for(c=0;5>c;c+=1)l[c][(2*a+3*c)%5]=K(b[a][c],L[a][c]);for(a=0;5>a;a+=1)for(c=0;5>c;c+=1)b[a][c]=v(l[a][c],new e(~l[(a+1)%5][c].a&l[(a+2)%5][c].a,~l[(a+1)%5][c].b&l[(a+2)%5][c].b));b[0][0]=v(b[0][0],M[h]);}return b}var L,M;M=[new e(0,1),new e(0,32898),new e(2147483648,32906),new e(2147483648,2147516416),new e(0,32907),new e(0,2147483649),new e(2147483648,2147516545),new e(2147483648,32777),new e(0,138),new e(0,136),new e(0,2147516425),new e(0,2147483658),
new e(0,2147516555),new e(2147483648,139),new e(2147483648,32905),new e(2147483648,32771),new e(2147483648,32770),new e(2147483648,128),new e(0,32778),new e(2147483648,2147483658),new e(2147483648,2147516545),new e(2147483648,32896),new e(0,2147483649),new e(2147483648,2147516424)];L=[[0,36,3,41,18],[1,44,10,45,2],[62,6,43,15,61],[28,55,25,21,56],[27,20,39,8,14]];"function"===typeof undefined&&undefined.amd?undefined(function(){return w}):(module.exports&&
(module.exports=w),exports=w);})(commonjsGlobal);
});

var numberChars = '0123456789';
var lowerCaseChars = 'abcdefghijklmnopqrstuvwxyz';
var upperCaseChars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function generateAlphabet(type) {
  switch (type) {
    case 10:
      return numberChars;
    case 62:
      return upperCaseChars + lowerCaseChars + numberChars;
    case 64:
      return upperCaseChars + lowerCaseChars + numberChars + '+/';
    case 94:
      return new Array(94).fill(0).map(function (v, i) {
        return String.fromCharCode(i + 33);
      }).join('');
  }
}

var twoInPowerN = [];

for (var i = 0; i < 8; i++) {
  twoInPowerN[i] = Math.pow(2, i + 1) - 1;
}

/**
 *
 * @param {number} blockCharsCount
 * @param {number} alphabetLen
 */
function preparePowN(alphabetLen, blockCharsCount) {
  var powN = [];
  for (var _i = 0, pow = 1; _i < blockCharsCount; _i++, pow *= alphabetLen) {
    powN[_i] = pow;
  }

  return powN;
}

/**
 *
 * @param {number} charsCount
 * @param {number} maxBitsCount
 * @param {number} radix
 */
function getOptimalBitsCount(charsCount, maxBitsCount) {
  var radix = arguments.length > 2 && arguments[2] !== undefined ? arguments[2] : 2;

  var bitsCount = 0;
  var charsCountInBits = 0;
  var n1 = logBaseN(charsCount, radix);
  var charsCountLog = Math.log(radix) / Math.log(charsCount);
  var maxRatio = 0;

  for (var n = n1; n <= maxBitsCount; n++) {
    var l1 = Math.ceil(n * charsCountLog);
    var ratio = n / l1;

    if (ratio > maxRatio) {
      maxRatio = ratio;
      bitsCount = n;
      charsCountInBits = l1;
    }
  }

  return {
    bitsCount: bitsCount,
    charsCountInBits: charsCountInBits
  };
}

/**
 *
 * @param {number} value
 * @param {number} radix
 */
function logBaseN(value, radix) {
  return Math.floor(Math.log(value) / Math.log(radix));
}

/**
 *
 * @param {string} str
 */
function strToUtf8Bytes(str) {
  var utf8 = [];
  for (var _i2 = 0; _i2 < str.length; _i2++) {
    var charcode = str.charCodeAt(_i2);
    if (charcode < 0x80) utf8.push(charcode);else if (charcode < 0x800) {
      utf8.push(0xc0 | charcode >> 6, 0x80 | charcode & 0x3f);
    } else if (charcode < 0xd800 || charcode >= 0xe000) {
      utf8.push(0xe0 | charcode >> 12, 0x80 | charcode >> 6 & 0x3f, 0x80 | charcode & 0x3f);
    } else {
      _i2++;
      // UTF-16 encodes 0x10000-0x10FFFF by
      // subtracting 0x10000 and splitting the
      // 20 bits of 0x0-0xFFFFF into two halves
      charcode = 0x10000 + ((charcode & 0x3ff) << 10 | str.charCodeAt(_i2) & 0x3ff);
      utf8.push(0xf0 | charcode >> 18, 0x80 | charcode >> 12 & 0x3f, 0x80 | charcode >> 6 & 0x3f, 0x80 | charcode & 0x3f);
    }
  }
  return utf8;
}

/**
 *
 * @param {number[]} bytes
 */
function bytesToUtf8Str(bytes) {
  var i = void 0;
  var c = void 0;
  var char2 = void 0;
  var char3 = void 0;

  var out = '';
  var len = bytes.length;
  i = 0;
  while (i < len) {
    c = bytes[i++];
    switch (c >> 4) {
      case 0:
      case 1:
      case 2:
      case 3:
      case 4:
      case 5:
      case 6:
      case 7:
        // 0xxxxxxx
        out += String.fromCharCode(c);
        break;
      case 12:
      case 13:
        // 110x xxxx   10xx xxxx
        char2 = bytes[i++];
        out += String.fromCharCode((c & 0x1F) << 6 | char2 & 0x3F);
        break;
      case 14:
        // 1110 xxxx  10xx xxxx  10xx xxxx
        char2 = bytes[i++];
        char3 = bytes[i++];
        out += String.fromCharCode((c & 0x0F) << 12 | (char2 & 0x3F) << 6 | (char3 & 0x3F) << 0);
        break;
      default:
        break;
    }
  }

  return out;
}

var classCallCheck = function (instance, Constructor) {
  if (!(instance instanceof Constructor)) {
    throw new TypeError("Cannot call a class as a function");
  }
};

var createClass = function () {
  function defineProperties(target, props) {
    for (var i = 0; i < props.length; i++) {
      var descriptor = props[i];
      descriptor.enumerable = descriptor.enumerable || false;
      descriptor.configurable = true;
      if ("value" in descriptor) descriptor.writable = true;
      Object.defineProperty(target, descriptor.key, descriptor);
    }
  }

  return function (Constructor, protoProps, staticProps) {
    if (protoProps) defineProperties(Constructor.prototype, protoProps);
    if (staticProps) defineProperties(Constructor, staticProps);
    return Constructor;
  };
}();

/* eslint no-bitwise: 0, no-plusplus: 0 */

/**
 *
 * @param alphabet 字母表
 * @param blockMaxBitsCount 最大分区位数
 * @constructor
 */

var BaseN = function () {
  function BaseN(alphabet) {
    var blockMaxBitsCount = arguments.length > 1 && arguments[1] !== undefined ? arguments[1] : 64;
    classCallCheck(this, BaseN);

    this.alphabet = alphabet;

    // 字母表长度
    this.alphabetLen = alphabet.length;
    this.blockMaxBitsCount = blockMaxBitsCount;
    var bitsCharsCount = getOptimalBitsCount(this.alphabetLen, this.blockMaxBitsCount, 2);

    // 分区位数
    this.blockBitsCount = bitsCharsCount.bitsCount;

    // 分区编码字符数
    this.blockCharsCount = bitsCharsCount.charsCountInBits;

    this.powN = preparePowN(this.alphabetLen, this.blockCharsCount);

    // turn the alphabet in id:char to char:id
    this.inverseAlphabet = {};
    for (var i = 0; i < this.alphabetLen; i++) {
      this.inverseAlphabet[this.alphabet[i]] = i;
    }
  }

  /**
   *
   * @param {string} str
   */


  createClass(BaseN, [{
    key: 'encodeString',
    value: function encodeString(str) {
      return this.encodeBytes(strToUtf8Bytes(str));
    }

    /**
     *
     * @param {number[]} data
     */

  }, {
    key: 'encodeBytes',
    value: function encodeBytes(data) {
      if (!data || data.length === 0) return '';

      var blockBitsCount = this.blockBitsCount;
      var blockCharsCount = this.blockCharsCount;

      var mainBitsLength = Math.floor(data.length * 8 / blockBitsCount) * blockBitsCount;
      var tailBitsLength = data.length * 8 - mainBitsLength;
      var mainCharsCount = Math.floor(mainBitsLength * blockCharsCount / blockBitsCount);
      var tailCharsCount = Math.floor((tailBitsLength * blockCharsCount + blockBitsCount - 1) / blockBitsCount);
      var iterCount = Math.floor(mainCharsCount / blockCharsCount);

      var result = [];

      for (var i = 0; i < iterCount; i++) {
        this.encodeBlock(data, result, i, blockBitsCount, blockCharsCount);
      }
      if (tailBitsLength !== 0) {
        var bits = getBitsN(data, mainBitsLength, tailBitsLength);
        this.bitsToChars(result, mainCharsCount, tailCharsCount, bits);
      }

      return result.join('');
    }

    /**
     *
     * @param {number[]} src
     * @param {string[]} dst
     * @param {number} index
     * @param {number} blockBitsCount
     * @param {number} blockCharsCount
     */

  }, {
    key: 'encodeBlock',
    value: function encodeBlock(src, dst, index, blockBitsCount, blockCharsCount) {
      var charInd = index * blockCharsCount;
      var bitInd = index * blockBitsCount;
      var bits = getBitsN(src, bitInd, blockBitsCount);
      this.bitsToChars(dst, charInd, blockCharsCount, bits);
    }

    /**
     *
     * @param {string[]} chars
     * @param {number} index
     * @param {number} count
     * @param {number} initBlock
     */

  }, {
    key: 'bitsToChars',
    value: function bitsToChars(chars, index, count, initBlock) {
      var block = initBlock;
      for (var i = 0; i < count; i++) {
        chars[index + i] = this.alphabet[block % this.alphabetLen];
        block = Math.floor(block / this.alphabetLen);
      }
    }
  }, {
    key: 'decodeToString',
    value: function decodeToString(str) {
      return bytesToUtf8Str(this.decodeToBytes(str));
    }
  }, {
    key: 'decodeToBytes',
    value: function decodeToBytes(data) {
      if (!data || data.length === 0) return [];

      var blockBitsCount = this.blockBitsCount;
      var blockCharsCount = this.blockCharsCount;

      var globalBitsLength = Math.floor((Math.floor((data.length - 1) * blockBitsCount / blockCharsCount) + 8) / 8) * 8;
      var mainBitsLength = Math.floor(globalBitsLength / blockBitsCount) * blockBitsCount;
      var tailBitsLength = globalBitsLength - mainBitsLength;
      var mainCharsCount = Math.floor(mainBitsLength * blockCharsCount / blockBitsCount);
      var tailCharsCount = Math.floor((tailBitsLength * blockCharsCount + blockBitsCount - 1) / blockBitsCount);
      var tailBits = this.charsToBits(data, mainCharsCount, tailCharsCount);
      if (tailBitsLength >= 32 ? 0 : tailBits >> tailBitsLength !== 0) {
        globalBitsLength += 8;
        mainBitsLength = Math.floor(globalBitsLength / blockBitsCount) * blockBitsCount;
        tailBitsLength = globalBitsLength - mainBitsLength;
        mainCharsCount = Math.floor(mainBitsLength * blockCharsCount / blockBitsCount);
        tailCharsCount = Math.floor((tailBitsLength * blockCharsCount + blockBitsCount - 1) / blockBitsCount);
      }
      var iterCount = Math.floor(mainCharsCount / blockCharsCount);

      var result = [];
      for (var i = 0; i < iterCount; i++) {
        this.decodeBlock(data, result, i, blockBitsCount, blockCharsCount);
      }
      if (tailCharsCount !== 0) {
        var bits = this.charsToBits(data, mainCharsCount, tailCharsCount);
        addBitsN(result, bits, mainBitsLength, tailBitsLength);
      }

      return result;
    }
  }, {
    key: 'decodeBlock',
    value: function decodeBlock(src, dst, index, blockBitsCount, blockCharsCount) {
      var charInd = index * blockCharsCount;
      var bitInd = index * blockBitsCount;
      var bits = this.charsToBits(src, charInd, blockCharsCount);
      addBitsN(dst, bits, bitInd, blockBitsCount);
    }
  }, {
    key: 'charsToBits',
    value: function charsToBits(data, index, count) {
      var result = 0;
      for (var i = 0; i < count; i++) {
        var bigInt = this.inverseAlphabet[data[index + i]];
        result += bigInt * this.powN[i];
      }
      return result;
    }
  }]);
  return BaseN;
}();

function getBitsN(data, bitPos, bitsCount) {
  var result = 0;

  var curBytePos = Math.floor(bitPos / 8);
  var curBitInBytePos = bitPos % 8;
  var xLength = Math.min(bitsCount, 8 - curBitInBytePos);

  if (xLength !== 0) {
    var bigInt = data[curBytePos];
    result = (bigInt >> 8 - xLength - curBitInBytePos & twoInPowerN[7 - curBitInBytePos]) << bitsCount - xLength;

    curBytePos += Math.floor((curBitInBytePos + xLength) / 8);
    curBitInBytePos = (curBitInBytePos + xLength) % 8;

    var x2Length = bitsCount - xLength;
    if (x2Length > 8) x2Length = 8;

    while (x2Length > 0) {
      xLength += x2Length;
      result |= data[curBytePos] >> 8 - x2Length << bitsCount - xLength;

      curBytePos += Math.floor((curBitInBytePos + x2Length) / 8);
      curBitInBytePos = (curBitInBytePos + x2Length) % 8;

      x2Length = bitsCount - xLength;
      if (x2Length > 8) x2Length = 8;
    }
  }

  return result;
}

function addBitsN(data, value, bitPos, bitsCount) {
  var curBytePos = Math.floor(bitPos / 8);
  var curBitInBytePos = bitPos % 8;

  var xLength = Math.min(bitsCount, 8 - curBitInBytePos);
  if (xLength !== 0) {
    var rightShiftBits = bitsCount + curBitInBytePos - 8;
    // todo: here is something related to BigInteger implementation of C#
    // like `29 >> -2` is converted to `29 << 2`, but there is no such logic
    // in javascript, so here use a tenary expression
    var x1 = rightShiftBits >= 0 ? value >> rightShiftBits : value << -rightShiftBits;
    x1 &= twoInPowerN[7 - curBitInBytePos];
    x1 &= 0xFF;
    data[curBytePos] |= x1;

    curBytePos += Math.floor((curBitInBytePos + xLength) / 8);
    curBitInBytePos = (curBitInBytePos + xLength) % 8;

    var x2Length = bitsCount - xLength;
    if (x2Length > 8) x2Length = 8;

    while (x2Length > 0) {
      xLength += x2Length;
      var x2 = value >> bitsCount - xLength << 8 - x2Length & 0xFF;
      data[curBytePos] |= x2;

      curBytePos += Math.floor((curBitInBytePos + x2Length) / 8);
      curBitInBytePos = (curBitInBytePos + x2Length) % 8;

      x2Length = bitsCount - xLength;
      if (x2Length > 8) x2Length = 8;
    }
  }
}

/* eslint-disable radix, no-plusplus */

function getHMAC(hashedKey, info) {
  var sha3Hmac = new sha3('SHA3-512', 'TEXT');
  sha3Hmac.setHMACKey(hashedKey, 'TEXT');

  sha3Hmac.update(info.domain$ + '-' + info.username$ + '_' + info.salt$);

  return sha3Hmac.getHMAC('HEX');
}

function hash(info) {
  var sha3$$1 = new sha3('SHA3-512', 'TEXT', { numRounds: info.itCount$ });
  sha3$$1.update(info.password$);
  return sha3$$1.getHash('HEX');
}

function mapKeyToCharset(pwd, len, charset) {
  var key = new BaseN(generateAlphabet(charset)).encodeString(pwd);

  if (key.length < len) {
    window.alert('出问题了，请联系作者:)');
  }

  return key.slice(0, len);
}

function generate(info) {
  var hashedKey = hash(info);
  var hmac = getHMAC(hashedKey, info);
  return mapKeyToCharset(hmac, info.passOutLen$, info.charset$);
}

/**
 * V0 黄金向量入口：用维护前保存的 12 组向量校验维护后 V0 源码，
 * 用 rollup 打包成 CommonJS 后在 Node 中执行，输出 JSON。
 */

var SALT_DUMMY = 'I am a dummy salt. Do not use me.';
var SALT_INSTALL = '9rjixtK35p091K2glFZWDgueRFqmSNfX';

var cases = [{
  id: 'V0-001',
  note: '默认参数（dummy salt）',
  domain: 'www.example.com',
  username: '',
  master: 'correct horse battery staple',
  len: 16,
  charset: 94,
  itCount: 100,
  salt: SALT_DUMMY
}, {
  id: 'V0-002',
  note: '安装页默认 salt',
  domain: 'example.com',
  username: '',
  master: 'correct horse battery staple',
  len: 16,
  charset: 94,
  itCount: 100,
  salt: SALT_INSTALL
}, {
  id: 'V0-003',
  note: '自定义 salt',
  domain: 'login.example.org',
  username: 'alice',
  master: 'another master secret',
  len: 24,
  charset: 94,
  itCount: 50,
  salt: 'unit-test-salt'
}, {
  id: 'V0-004',
  note: '长度 32',
  domain: 'example.net',
  username: '',
  master: 'length-test-master',
  len: 32,
  charset: 62,
  itCount: 100,
  salt: SALT_INSTALL
}, {
  id: 'V0-005',
  note: '长度 6',
  domain: 'example.net',
  username: '',
  master: 'length-test-master',
  len: 6,
  charset: 94,
  itCount: 100,
  salt: SALT_INSTALL
}, {
  id: 'V0-006',
  note: '字符集 64',
  domain: 'mail.example.com',
  username: 'bob',
  master: 'charset-master',
  len: 20,
  charset: 64,
  itCount: 100,
  salt: SALT_DUMMY
}, {
  id: 'V0-007',
  note: '字符集 62',
  domain: 'mail.example.com',
  username: 'bob',
  master: 'charset-master',
  len: 20,
  charset: 62,
  itCount: 100,
  salt: SALT_DUMMY
}, {
  id: 'V0-008',
  note: '字符集 10',
  domain: 'mail.example.com',
  username: 'bob',
  master: 'charset-master',
  len: 20,
  charset: 10,
  itCount: 100,
  salt: SALT_DUMMY
}, {
  id: 'V0-009',
  note: '迭代 1',
  domain: 'example.com',
  username: '',
  master: 'iteration-master',
  len: 16,
  charset: 94,
  itCount: 1,
  salt: SALT_INSTALL
}, {
  id: 'V0-010',
  note: '迭代 1000',
  domain: 'example.com',
  username: '',
  master: 'iteration-master',
  len: 16,
  charset: 94,
  itCount: 1000,
  salt: SALT_INSTALL
}, {
  id: 'V0-011',
  note: '多级域名 + 用户名',
  domain: 'sub.deep.example.co.uk',
  username: 'Carol',
  master: 'subdomain master',
  len: 18,
  charset: 94,
  itCount: 100,
  salt: 'salt with spaces and 中文'
}, {
  id: 'V0-012',
  note: 'Unicode 用户名与主密码（锁定 UTF-8/BaseN 行为）',
  domain: 'xn--mnchen-3ya.de',
  username: '张三',
  master: '密码-test-密码',
  len: 16,
  charset: 94,
  itCount: 100,
  salt: SALT_INSTALL
}];

var results = cases.map(function (c) {
  var password = generate({
    domain$: c.domain,
    username$: c.username,
    password$: c.master,
    passOutLen$: c.len,
    charset$: c.charset,
    itCount$: c.itCount,
    salt$: c.salt
  });
  return {
    id: c.id,
    note: c.note,
    inputs: {
      domain: c.domain,
      username: c.username,
      master: c.master,
      passOutLen: c.len,
      charset: c.charset,
      itCount: c.itCount,
      salt: c.salt
    },
    password: password
  };
});

// eslint-disable-next-line no-console
console.log(JSON.stringify({ source: 'e-cloud/1pass@0.5.0 src (pre-maintenance)', cases: results }, null, 2));

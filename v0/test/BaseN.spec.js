import BaseN from '../src/lib/BaseN';
import { alphabets } from '../src/lib/BaseNHelpers'
import { expect } from 'chai';

describe('BaseN Tests', () => {
  describe('with short string', () => {
    const originStr = 'test';
    it('should encode the target string under alphabet 10', () => {
      const res = new BaseN('0123456789', 64).encodeString(originStr);

      expect(res).to.equal('8475082591');
    });

    it('should decode the target string under alphabet 10', () => {
      const res = new BaseN('0123456789', 64).decodeToString('8475082591');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 32', () => {
      const res = new BaseN(alphabets['32'], 64).encodeString(originStr);

      expect(res).to.equal('ORSXG5A');
    });

    it('should decode the target string under alphabet 32', () => {
      const res = new BaseN(alphabets['32'], 64).decodeToString('ORSXG5A');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 62', () => {
      const res = new BaseN(alphabets['62'], 64).encodeString(originStr);

      expect(res).to.equal('48vJIC');
    });

    it('should decode the target string under alphabet 62', () => {
      const res = new BaseN(alphabets['62'], 64).decodeToString('48vJIC');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 64', () => {
      const res = new BaseN(alphabets['64'], 64).encodeString(originStr);

      expect(res).to.equal('dGVzdA');
    });

    it('should decode the target string under alphabet 64', () => {
      const res = new BaseN(alphabets['64'], 64).decodeToString('dGVzdA');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 85', () => {
      const res = new BaseN(alphabets['85'], 64).encodeString(originStr);

      expect(res).to.equal('8NfCF');
    });

    it('should decode the target string under alphabet 85', () => {
      const res = new BaseN(alphabets['85'], 64).decodeToString('8NfCF');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 91', () => {
      const res = new BaseN(alphabets['91'], 64).encodeString(originStr);

      expect(res).to.equal('_oe90');
    });

    it('should decode the target string under alphabet 91', () => {
      const res = new BaseN(alphabets['91'], 64).decodeToString('_oe90');

      expect(res).to.equal(originStr);
    });
  });

  describe('with long string', () => {
    const originStr = 'xcvjnadad+-*erev;2[]3;4';

    it('should encode the target string under alphabet 10', () => {
      const res = new BaseN('0123456789', 64).encodeString(originStr);

      // 历史实现 getBitsN/addBitsN 只有 32 位位运算，alphabet 10 的 blockBitsCount=63，
      // 长串编码高位会被截断。期望值由 scripts/legacy/capture-basn-historical.cjs 采集，
      // 属于 0.5.0/0.5.1 的冻结基线，不得改回上游 64 位实现的期望值。
      expect(res).to.equal('29732206010000000000573717795100000000');
    });

    it('should decode the target string under alphabet 10', () => {
      // 编码时高位已丢失，解码无法还原原文；此处锁定历史实际解码结果。
      const res = new BaseN('0123456789', 64).decodeToString('29732206010000000000573717795100000000');

      expect(res).to.equal('~cv\u0000~cv`\u104b\u104b\u0600');
    });

    it('should encode the target string under alphabet 32', () => {
      const res = new BaseN(alphabets['32'], 64).encodeString(originStr);

      expect(res).to.equal('PBRXM2TOMFSGCZBLFUVGK4TFOY5TEW25GM5TE');
    });

    it('should decode the target string under alphabet 32', () => {
      const res = new BaseN(alphabets['32'], 64).decodeToString('PBRXM2TOMFSGCZBLFUVGK4TFOY5TEW25GM5TE');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 62', () => {
      const res = new BaseN(alphabets['62'], 64).encodeString(originStr);

      // alphabet 62 的 blockBitsCount=59，同样超出 32 位；锁定历史截断输出。
      expect(res).to.equal('n4pThBAAAAtaC9WBAAAA0A');
    });

    it('should decode the target string under alphabet 62', () => {
      // 同 alphabet 10：解码历史截断密文得到的历史结果。
      const res = new BaseN(alphabets['62'], 64).decodeToString('n4pThBAAAAtaC9WBAAAA0A');

      expect(res).to.equal('~cv\n~cvke{\u0001+e{d4');
    });

    it('should encode the target string under alphabet 64', () => {
      const res = new BaseN(alphabets['64'], 64).encodeString(originStr);

      expect(res).to.equal('eGN2am5hZGFkKy0qZXJldjsyW10zOzE');
    });

    it('should decode the target string under alphabet 64', () => {
      const res = new BaseN(alphabets['64'], 64).decodeToString('eGN2am5hZGFkKy0qZXJldjsyW10zOzE');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 85', () => {
      const res = new BaseN(alphabets['85'], 64).encodeString(originStr);

      expect(res).to.equal("3ok[Ga'IID]5K1A*@DTAG#1#4n\\H&");
    });

    it('should decode the target string under alphabet 85', () => {
      const res = new BaseN(alphabets['85'], 64).decodeToString("3ok[Ga'IID]5K1A*@DTAG#1#4n\\H&");

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 91', () => {
      const res = new BaseN(alphabets['91'], 64).encodeString(originStr);

      expect(res).to.equal('eq|m!7LR6Yo+s,WdUop9Y^FQY:6pA');
    });

    it('should decode the target string under alphabet 91', () => {
      const res = new BaseN(alphabets['91'], 64).decodeToString('eq|m!7LR6Yo+s,WdUop9Y^FQY:6pA');

      expect(res).to.equal(originStr);
    });
  });

  describe('with long long long string', () => {
    const originStr = '1235wdsd*&%@34155516.]\'{}>>"|;:`~)(_9-!@#$%^&*($ksjriojgsd+8*-+9*/e89rt8+28234*s/-*t8445756gh';

    it('should encode the target string under alphabet 10', () => {
      const res = new BaseN('0123456789', 64).encodeString(originStr);

      // 超长输入下 32 位块的截断更明显（132 字符，而 64 位实现应为 174 字符）；
      // 历史密码生成只取前 passOutLen 个字符，因此该截断直接影响真实输出。
      expect(res).to.equal('077025384200000000004147366390000000000028635320200000000007035978312000000000457932442000000000066902832310000000003891672980000000');
    });

    it('should decode the target string under alphabet 10', () => {
      const res = new BaseN('0123456789', 64).decodeToString('077025384200000000004147366390000000000028635320200000000007035978312000000000457932442000000000066902832310000000003891672980000000');

      expect(res).to.equal('(\u000f\n(\u000f\n\u0004\u001e\u001b\u0000\u001e\u001bD\u00eaL\u00eaL\u0179\t=\t=\u001466\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000');
    });

    it('should encode the target string under alphabet 32', () => {
      const res = new BaseN(alphabets['32'], 64).encodeString(originStr);

      expect(res).to.equal('GEZDGNLXMRZWIKRGEVADGNBRGU2TKMJWFZOSO635HY7CE7B3HJQH4KJIL44S2IKAEMSCKXRGFIUCI23TNJZGS33KM5ZWIKZYFIWSWOJKF5STQOLSOQ4CWMRYGIZTIKTTF4WSU5BYGQ2DKNZVGZTWI');
    });

    it('should decode the target string under alphabet 32', () => {
      const res = new BaseN(alphabets['32'], 64).decodeToString('GEZDGNLXMRZWIKRGEVADGNBRGU2TKMJWFZOSO635HY7CE7B3HJQH4KJIL44S2IKAEMSCKXRGFIUCI23TNJZGS33KM5ZWIKZYFIWSWOJKF5STQOLSOQ4CWMRYGIZTIKTTF4WSU5BYGQ2DKNZVGZTWI');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 62', () => {
      const res = new BaseN(alphabets['62'], 64).encodeString(originStr);

      // 同 alphabet 10 超长输入：锁定历史截断输出（68 字符）。
      expect(res).to.equal('EgGCeBAAAAIzIvxBAAAAI0hhYAAAAAlBqe3BAAAA3ii6nBAAAAUN1I9BAAAAAfG5Z8AA');
    });

    it('should decode the target string under alphabet 62', () => {
      const res = new BaseN(alphabets['62'], 64).decodeToString('EgGCeBAAAAIzIvxBAAAAI0hhYAAAAAlBqe3BAAAA3ii6nBAAAAUN1I9BAAAAAfG5Z8AA');

      expect(res).to.equal('!\u0671\n!\u0671\u0001\ua39f\u038a\u039f\u03b7\u0006w\u0000\u001d9\u001b\u001d9\u28ed\f\u2000');
    });

    it('should encode the target string under alphabet 64', () => {
      const res = new BaseN(alphabets['64'], 64).encodeString(originStr);

      expect(res).to.equal('MTIzNXdkc2QqJiVAMzQxNTU1MTYuXSd7fT4+Inw7OmB+KShfOS0hQCMkJV4mKigka3NqcmlvamdzZCs4Ki0rOSovZTg5cnQ4KzI4MjM0KnMvLSp0ODQ0NTc1Nmdo');
    });

    it('should decode the target string under alphabet 64', () => {
      const res = new BaseN(alphabets['64'], 64).decodeToString('MTIzNXdkc2QqJiVAMzQxNTU1MTYuXSd7fT4+Inw7OmB+KShfOS0hQCMkJV4mKigka3NqcmlvamdzZCs4Ki0rOSovZTg5cnQ4KzI4MjM0KnMvLSp0ODQ0NTc1Nmdo');

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 85', () => {
      const res = new BaseN(alphabets['85'], 64).encodeString(originStr);

      expect(res).to.equal("BOte0*cY@G,HHO.DggG1H*R)2OiTm/=hK6IsAjoHP[QOI>Cu@3AR\":,hDU7-26FNC!a@lB\\d?(F2/3P.m?GP.$4BH3>('l.&SgG1qYe.0LHE&3+L3`24\"");
    });

    it('should decode the target string under alphabet 85', () => {
      const res = new BaseN(alphabets['85'], 64).decodeToString("BOte0*cY@G,HHO.DggG1H*R)2OiTm/=hK6IsAjoHP[QOI>Cu@3AR\":,hDU7-26FNC!a@lB\\d?(F2/3P.m?GP.$4BH3>('l.&SgG1qYe.0LHE&3+L3`24\"");

      expect(res).to.equal(originStr);
    });

    it('should encode the target string under alphabet 91', () => {
      const res = new BaseN(alphabets['91'], 64).encodeString(originStr);

      expect(res).to.equal('bR)YS;9!HT6dawzAgS1N<:81+iu%h>Y]=V|bc^|Q9?jcx.`kyWfjz0$GN53Z8=jdGlo^s34!L#8dba.+8Q&6/@nU|tdjlEC2_O;jw#nUOu%kgb97hkA');
    });

    it('should decode the target string under alphabet 91', () => {
      const res = new BaseN(alphabets['91'], 64).decodeToString('bR)YS;9!HT6dawzAgS1N<:81+iu%h>Y]=V|bc^|Q9?jcx.`kyWfjz0$GN53Z8=jdGlo^s34!L#8dba.+8Q&6/@nU|tdjlEC2_O;jw#nUOu%kgb97hkA');

      expect(res).to.equal(originStr);
    });
  });

  // 0.5.x 冻结基线：getOptimalBitsCount 从 floor(log2(alphabetLen)) 开始搜索，
  // alphabet 10（"0123456789"）与 alphabet 62 会选到 63/59 位的块宽，而
  // getBitsN/addBitsN 只实现 32 位运算。该行为参与真实密码生成（alphabet 由
  // charset 决定），属于历史密码输出的一部分，只能锁定、不能"修复"。
  describe('with 32-bit block truncation (frozen 0.5.x behavior)', () => {
    it('should keep the historical block configuration', () => {
      const expected = {
        '10': [63, 19],
        '32': [5, 1],
        '62': [59, 10],
        '64': [6, 1],
        '85': [32, 5],
        '91': [13, 2]
      };

      Object.keys(expected).forEach((key) => {
        const alphabet = key === '10' ? '0123456789' : alphabets[key];
        const codec = new BaseN(alphabet, 64);

        expect([codec.blockBitsCount, codec.blockCharsCount]).to.deep.equal(expected[key]);
      });
    });

    it('should keep the historical truncated lengths for the long vector', () => {
      const originStr = 'xcvjnadad+-*erev;2[]3;4';

      // 64 位实现下 alphabet 10 应为 56 字符、alphabet 62 应为 32 字符；
      // 历史实现只产出 38 / 22 字符（负数块被 Array#join 丢弃）。
      expect(new BaseN('0123456789', 64).encodeString(originStr)).to.have.length(38);
      expect(new BaseN(alphabets['62'], 64).encodeString(originStr)).to.have.length(22);
    });
  });
});

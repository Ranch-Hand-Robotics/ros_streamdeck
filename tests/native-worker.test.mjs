import assert from "node:assert/strict";
import test from "node:test";
import {
  encode,
  fieldValue,
  integer64,
  messageFromJson,
} from "../worker/native-worker.mjs";

test("JSON bridge preserves 64-bit precision and does not reinterpret ordinary strings", () => {
  assert.equal(integer64("9223372036854775807"), 9223372036854775807n);
  assert.equal(integer64(42), 42n);
  for (const value of [9007199254740992, "9223372036854775808", "1.5", true]) {
    assert.throws(() => integer64(value));
  }
  assert.throws(() => integer64("-1", true));
  assert.deepEqual(
    JSON.parse(
      encode({
        safe: 42n,
        large: 9223372036854775807n,
        text: "123n",
        array: new Int32Array([1, 2]),
      }),
    ),
    { safe: 42, large: "9223372036854775807", text: "123n", array: [1, 2] },
  );
});

test("message conversion is schema-directed and rejects unknown fields", () => {
  class Message {
    static ROSMessageDef = {
      fields: [
        { name: "count", type: { type: "int64", isPrimitiveType: true } },
        {
          name: "names",
          type: { type: "string", isPrimitiveType: true, isArray: true },
        },
      ],
    };
    constructor(value) {
      Object.assign(this, value);
    }
  }
  const message = messageFromJson({}, Message, {
    count: "42",
    names: ["123n"],
  });
  assert.equal(message.count, 42n);
  assert.deepEqual(message.names, ["123n"]);
  assert.throws(
    () => messageFromJson({}, Message, { typo: true }),
    /Unknown ROS field/,
  );
  assert.throws(() => messageFromJson({}, Message, { names: "text" }), /array/);
  assert.equal(fieldValue({ nested: [{ value: 0 }] }, "nested.0.value"), 0);
  assert.throws(() => fieldValue({}, "__proto__.constructor"));
});

test("nested message arrays stay plain when passed into generated constructors", () => {
  class Child {
    static ROSMessageDef = {
      fields: [
        { name: "count", type: { type: "int64", isPrimitiveType: true } },
      ],
    };
    constructor(value) {
      this._count = value.count;
    }
    get count() {
      return this._count;
    }
    toPlainObject() {
      return { count: this.count };
    }
  }
  class Parent {
    static ROSMessageDef = {
      fields: [
        {
          name: "children",
          type: {
            type: "Child",
            pkgName: "demo",
            isArray: true,
            isPrimitiveType: false,
          },
        },
      ],
    };
    constructor(value) {
      this.children = value.children.map((child) =>
        Object.fromEntries(
          Object.entries(child).filter(([name]) => name === "count"),
        ),
      );
    }
  }
  const ros = {
    require: (name) => {
      assert.equal(name, "demo/msg/Child");
      return Child;
    },
  };
  const message = messageFromJson(ros, Parent, { children: [{ count: "42" }] });
  assert.deepEqual(message.children, [{ count: 42n }]);
});

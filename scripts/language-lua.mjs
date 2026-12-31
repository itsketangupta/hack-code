import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
export function runLua(data, emit) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  lua.lua_pushjsfunction(L, (state) => {
    const values = [];
    const count = lua.lua_gettop(state);
    for (let i = 1; i <= count; i++) {
      values.push(to_jsstring(lauxlib.luaL_tolstring(state, i)));
      lua.lua_pop(state, 1);
    }
    emit("stdout", values.join("\t"));
    return 0;
  });
  lua.lua_setglobal(L, to_luastring("print"));
  const status = lauxlib.luaL_dostring(L, to_luastring(data.code));
  if (status !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  lua.lua_close(L);
}

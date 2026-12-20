use std::mem::ManuallyDrop;
use std::ptr;
use windows::core::{implement, BSTR, GUID, HSTRING, PCWSTR};
use windows::Win32::Foundation::{
    DISP_E_PARAMNOTFOUND, HWND, RPC_E_CHANGED_MODE, S_FALSE, S_OK, VARIANT_FALSE, VARIANT_TRUE,
};
use windows::Win32::Media::Audio::{CoRegisterMessageFilter, IMessageFilter, IMessageFilter_Impl};
use windows::Win32::Media::HTASK;
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, IDispatch, COINIT_APARTMENTTHREADED, DISPATCH_METHOD,
    DISPATCH_PROPERTYGET, DISPATCH_PROPERTYPUT, DISPPARAMS, EXCEPINFO, INTERFACEINFO,
};
use windows::Win32::System::Ole::DISPID_PROPERTYPUT;
use windows::Win32::System::Variant::{
    VariantClear, VariantInit, VARENUM, VARIANT, VT_BOOL, VT_BSTR, VT_BYREF, VT_DISPATCH, VT_ERROR,
    VT_I2, VT_I4, VT_R4, VT_R8, VT_VARIANT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
};

const LOCALE_USER_DEFAULT: u32 = 0x0400;
const SERVERCALL_ISHANDLED: u32 = 0;
const SERVERCALL_REJECTED: u32 = 1;
const SERVERCALL_RETRYLATER: u32 = 2;
const PENDINGMSG_WAITDEFPROCESS: u32 = 2;

#[implement(IMessageFilter)]
struct RetryMessageFilter;

#[allow(non_snake_case)]
impl IMessageFilter_Impl for RetryMessageFilter_Impl {
    fn HandleInComingCall(
        &self,
        _dwcalltype: u32,
        _htaskcaller: HTASK,
        _dwcalltick: u32,
        _lpinterfaceinfo: *const INTERFACEINFO,
    ) -> u32 {
        SERVERCALL_ISHANDLED
    }

    fn RetryRejectedCall(&self, _htaskcallee: HTASK, dwtickcount: u32, dwrejecttype: u32) -> u32 {
        if (dwrejecttype == SERVERCALL_RETRYLATER || dwrejecttype == SERVERCALL_REJECTED)
            && dwtickcount < 5_000
        {
            150
        } else {
            u32::MAX
        }
    }

    fn MessagePending(&self, _htaskcallee: HTASK, _dwtickcount: u32, _dwpendingtype: u32) -> u32 {
        pump_sta_messages();
        PENDINGMSG_WAITDEFPROCESS
    }
}

pub(super) fn pump_sta_messages() {
    let mut msg = MSG::default();
    unsafe {
        while PeekMessageW(&mut msg, Some(HWND::default()), 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

pub(super) struct StaGuard {
    should_uninit: bool,
    prev_filter: Option<IMessageFilter>,
}

impl StaGuard {
    pub(super) fn init_with_retry_filter() -> Result<Self, String> {
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr == RPC_E_CHANGED_MODE {
            return Err("COM STA 初始化冲突 (RPC_E_CHANGED_MODE)".to_string());
        }
        if hr != S_OK && hr != S_FALSE {
            return Err(format!("CoInitializeEx 失败: 0x{:08X}", hr.0 as u32));
        }

        let filter: IMessageFilter = RetryMessageFilter.into();
        let mut prev_filter: Option<IMessageFilter> = None;
        if let Err(err) = unsafe { CoRegisterMessageFilter(&filter, Some(&mut prev_filter)) } {
            unsafe { CoUninitialize() };
            return Err(format!("CoRegisterMessageFilter 失败: {err}"));
        }

        Ok(Self {
            should_uninit: true,
            prev_filter,
        })
    }
}

impl Drop for StaGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CoRegisterMessageFilter(self.prev_filter.as_ref(), None);
        }
        self.prev_filter = None;
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

#[repr(transparent)]
pub(super) struct ComVariant(VARIANT);

impl ComVariant {
    pub(super) fn empty() -> Self {
        Self(unsafe { VariantInit() })
    }

    pub(super) fn from_bool(val: bool) -> Self {
        let mut v = Self::empty();
        unsafe {
            let inner = &mut *v.0.Anonymous.Anonymous;
            inner.vt = VT_BOOL;
            inner.Anonymous.boolVal = if val { VARIANT_TRUE } else { VARIANT_FALSE };
        }
        v
    }

    pub(super) fn from_i32(val: i32) -> Self {
        let mut v = Self::empty();
        unsafe {
            let inner = &mut *v.0.Anonymous.Anonymous;
            inner.vt = VT_I4;
            inner.Anonymous.lVal = val;
        }
        v
    }

    pub(super) fn from_str(val: &str) -> Self {
        let mut v = Self::empty();
        unsafe {
            let inner = &mut *v.0.Anonymous.Anonymous;
            inner.vt = VT_BSTR;
            inner.Anonymous.bstrVal = ManuallyDrop::new(BSTR::from(val));
        }
        v
    }

    pub(super) fn missing() -> Self {
        let mut v = Self::empty();
        unsafe {
            let inner = &mut *v.0.Anonymous.Anonymous;
            inner.vt = VT_ERROR;
            inner.Anonymous.scode = DISP_E_PARAMNOTFOUND.0;
        }
        v
    }

    pub(super) fn byref_variant(target: &mut ComVariant) -> Self {
        let mut v = Self::empty();
        unsafe {
            let inner = &mut *v.0.Anonymous.Anonymous;
            inner.vt = VARENUM(VT_VARIANT.0 | VT_BYREF.0);
            inner.Anonymous.pvarVal = &mut target.0 as *mut VARIANT;
        }
        v
    }

    pub(super) fn as_bool(&self) -> Option<bool> {
        unsafe {
            let inner = &self.0.Anonymous.Anonymous;
            (inner.vt == VT_BOOL).then(|| inner.Anonymous.boolVal == VARIANT_TRUE)
        }
    }

    pub(super) fn as_i32(&self) -> Option<i32> {
        unsafe {
            let inner = &self.0.Anonymous.Anonymous;
            (inner.vt == VT_I4).then_some(inner.Anonymous.lVal)
        }
    }

    pub(super) fn as_points(&self) -> Option<f64> {
        // Word returns Single for shape dimensions, Long for line coordinates
        // and a numeric Variant for Range.Information.
        unsafe {
            let inner = &self.0.Anonymous.Anonymous;
            let number = match inner.vt {
                VT_I2 => f64::from(inner.Anonymous.iVal),
                VT_I4 => f64::from(inner.Anonymous.lVal),
                VT_R4 => f64::from(inner.Anonymous.fltVal),
                VT_R8 => inner.Anonymous.dblVal,
                _ => return None,
            };
            number.is_finite().then_some(number)
        }
    }

    pub(super) fn as_string(&self) -> Option<String> {
        unsafe {
            let inner = &self.0.Anonymous.Anonymous;
            (inner.vt == VT_BSTR).then(|| (*inner.Anonymous.bstrVal).to_string())
        }
    }

    pub(super) fn as_dispatch(&self) -> Option<DispObj> {
        unsafe {
            let inner = &self.0.Anonymous.Anonymous;
            if inner.vt == VT_DISPATCH {
                (*inner.Anonymous.pdispVal)
                    .as_ref()
                    .map(|d| DispObj(d.clone()))
            } else {
                None
            }
        }
    }
}

impl Drop for ComVariant {
    fn drop(&mut self) {
        unsafe {
            let _ = VariantClear(&mut self.0);
        }
    }
}

#[derive(Clone)]
pub(super) struct DispObj(pub(super) IDispatch);

impl DispObj {
    fn dispid(&self, name: &str) -> Result<i32, String> {
        let wide = HSTRING::from(name);
        let mut names = [PCWSTR(wide.as_ptr())];
        let mut dispid = 0i32;
        unsafe {
            self.0
                .GetIDsOfNames(
                    &GUID::zeroed(),
                    names.as_mut_ptr(),
                    1,
                    LOCALE_USER_DEFAULT,
                    &mut dispid,
                )
                .map_err(|e| format!("COM GetIDsOfNames({name}) 失败: {e}"))?;
        }
        Ok(dispid)
    }

    fn invoke_raw(
        &self,
        name: &str,
        flags: windows::Win32::System::Com::DISPATCH_FLAGS,
        args_forward: &mut [ComVariant],
        is_put: bool,
    ) -> Result<ComVariant, String> {
        let dispid = self.dispid(name)?;
        // IDispatch requires positional arguments in reverse order inside rgvarg.
        args_forward.reverse();
        let mut named_put = DISPID_PROPERTYPUT;
        let dp = DISPPARAMS {
            rgvarg: if args_forward.is_empty() {
                ptr::null_mut()
            } else {
                args_forward.as_mut_ptr() as *mut VARIANT
            },
            rgdispidNamedArgs: if is_put {
                &mut named_put
            } else {
                ptr::null_mut()
            },
            cArgs: args_forward.len() as u32,
            cNamedArgs: u32::from(is_put),
        };
        let mut result = ComVariant::empty();
        let mut excep = EXCEPINFO::default();
        let mut arg_err = 0u32;

        let res = unsafe {
            self.0.Invoke(
                dispid,
                &GUID::zeroed(),
                LOCALE_USER_DEFAULT,
                flags,
                &dp,
                Some(&mut result.0),
                Some(&mut excep),
                Some(&mut arg_err),
            )
        };

        if let Err(err) = res {
            let desc = if !excep.bstrDescription.is_empty() {
                excep.bstrDescription.to_string()
            } else {
                err.message()
            };
            let scode = if excep.scode != 0 {
                excep.scode as u32
            } else {
                err.code().0 as u32
            };
            return Err(format!("COM Invoke({name}) 失败 (0x{scode:08X}): {desc}"));
        }

        Ok(result)
    }

    pub(super) fn get_prop(&self, name: &str) -> Result<ComVariant, String> {
        self.invoke_raw(name, DISPATCH_PROPERTYGET, &mut [], false)
    }

    pub(super) fn indexed_prop(&self, name: &str, index: i32) -> Result<ComVariant, String> {
        self.invoke_raw(
            name,
            DISPATCH_PROPERTYGET,
            &mut [ComVariant::from_i32(index)],
            false,
        )
    }

    pub(super) fn put_prop(&self, name: &str, val: ComVariant) -> Result<(), String> {
        let mut args = [val];
        let _ = self.invoke_raw(name, DISPATCH_PROPERTYPUT, &mut args, true)?;
        Ok(())
    }

    pub(super) fn call(&self, name: &str, args: &mut [ComVariant]) -> Result<ComVariant, String> {
        self.invoke_raw(name, DISPATCH_METHOD, args, false)
    }
}

export const config={
 root:process.env.COMMISSION_WORKSPACE||process.cwd(),
 dws:process.env.DWS_BIN||'dws',profile:process.env.DWS_PROFILE||'',base:process.env.DINGTALK_BASE_ID||'',
 browserProfile:process.env.OPENCLI_PROFILE||'',linkeSession:process.env.LINKE_SESSION||'linke-rules',
 sku:process.env.LINKE_SKU_ORDER_ID||'',order:process.env.LINKE_ORDER_ID||'',merchant:process.env.LINKE_MERCHANT_ID||'',
 account:process.env.LINKE_ACCOUNT_ID||'',detailUrl:process.env.LINKE_DETAIL_URL||'',
 laikeSession:process.env.LAIKE_SESSION||'laike-rules',laikeProfile:process.env.LAIKE_PROFILE||'',
 laikeGroup:process.env.LAIKE_GROUP_ID||'',laikeAccount:process.env.LAIKE_ROOT_ACCOUNT_ID||'',
 laikeLabel:process.env.LAIKE_ACCOUNT_LABEL||'',
 protectedIds:(process.env.COMMISSION_PROTECTED_IDS||'').split(',').filter(Boolean)
};
export function requireConfig(keys){for(const k of keys)if(!config[k])throw Error('缺少运行配置 '+k);}

const path=require('path'),{releaseConfig}=require('./scripts/build-inventory.cjs')
module.exports=releaseConfig(path.join(__dirname,'out'),require('./package.json').build)
